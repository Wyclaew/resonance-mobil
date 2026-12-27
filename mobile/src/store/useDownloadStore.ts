import * as Network from "expo-network";
import { create } from "zustand";

import { holdCpu, releaseCpu } from "../lib/cpuHold";
import { holdAwake } from "../audio/awake";
import {
  currentSourceId,
  DownloadCancelledError,
  downloadTrack,
  downloadedIds,
  isNetworkError,
  NoPlayableVersionError,
  pruneCache,
  removeDownload,
} from "../lib/downloads";
import { t } from "../lib/i18n.mobile";
import { premeasure } from "../lib/loudness";
import { getMobileSettings, useMobileSettings } from "../lib/mobileSettings";
import { shortReason, unavailableKind } from "../lib/relink";
import type { Track } from "../types";
import { useSettingsStore } from "./useSettingsStore";
import { useToastStore } from "./useToastStore";
import { useVersionPicker } from "./useVersionPicker";

export interface DownloadJob {
  track: Track;
  /** 0..1 */
  progress: number;
  /** waiting = ağ/Wi-Fi ya da otomatik yeniden deneme bekleniyor; KENDİLİĞİNDEN devam eder. */
  status: "queued" | "running" | "waiting" | "done" | "failed";
  error?: string;
  /** Sıradakini önden indirme — kullanıcının kuyruğunda gösterilmez. */
  speculative?: boolean;
  /** Çalınabilir sürüm bulunamadı: yeniden denemek boşuna, "Sürüm seç" gerekir. */
  needsPick?: boolean;
}

interface DownloadState {
  jobs: Record<string, DownloadJob>;
  /** Kalıcı indirilmiş parça kimlikleri (açılışta DB'den yüklenir). */
  downloaded: Set<string>;
  refresh: () => Promise<void>;
  /**
   * `permanent` false ise dosya LRU budamasına AÇIK kalır — ön indirme
   * (spekülatif) böyle yapılır, kullanıcının açıkça indirdiği korunur.
   * `speculative` true ise hata sessizdir: kullanıcı istemedi, rahatsız etme.
   */
  enqueue: (track: Track, opts?: { permanent?: boolean; speculative?: boolean }) => Promise<void>;
  /**
   * Sıradaki şarkıların önden indirilecekleri, sırayla. İlki her şeyin önüne geçer (birazdan
   * çalacak), diğerleri kullanıcının indirmelerinden sonra iner; artık sırada olmayanlar düşer.
   */
  prefetch: (tracks: Track[]) => void;
  /** Toplu indirme (listeyi çevrimdışına al) — indirilmişleri atlar. */
  enqueueMany: (tracks: Track[]) => Promise<number>;
  remove: (trackId: string) => Promise<void>;
  /** Başarısız/bekleyen işi hemen yeniden dene. */
  retry: (trackId: string) => void;
  /** Başarısız işleri listeden temizle. */
  clearFailed: () => void;
  /**
   * Parça elle başka yüklemeye bağlandı: eski sürümün dosyası artık yanlış kayıt —
   * silinir; indirilmişse ya da istenirse yeni sürüm indirilir.
   */
  replaceVersion: (track: Track, sourceId: string, download: boolean) => Promise<void>;
}

/**
 * İndirme kuyruğu — TEK SIRA çalışır.
 *
 * Neden paralel değil: mobil şebekede eşzamanlı indirme hem hızı bölüyor hem
 * de veri/pil tüketimini öngörülemez yapıyor (MOBILE.md §1).
 *
 * ⚠️ BUG'DI: bağlantı koptuğunda ya da Wi-Fi yokken iş "başarısız" sayılıp
 * listeden düşüyordu; kullanıcı "Tümünü indir"i yeniden basmak zorundaydı.
 * Artık iş BEKLER ve ağ gelince kaldığı bayttan devam eder.
 */
let running = false;
interface PendingItem {
  track: Track;
  permanent: boolean;
  speculative: boolean;
}
const pending: PendingItem[] = [];
/** Şu an inen iş. `item` sonradan kalıcıya yükseltilebilir; `ctl` iptal eder. */
let active: { item: PendingItem; ctl: AbortController; done: Promise<void> } | null = null;
/** İndirme sürerken ekran kapanırsa JS zamanlayıcıları ve işlemci dursun istemiyoruz. */
const CPU_HOLD_MS = 5 * 60_000;
/** Ağ/Wi-Fi bekleyen işler. */
const parked: PendingItem[] = [];
let listening = false;
/**
 * Geçici hatada (403, 5xx, bot doğrulaması, çıkarım aksaklığı) otomatik yeniden
 * deneme: önce 1 dk, sonra 5 dk sonra. "Tekrar dene"ye basmayı beklemeden.
 */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000];
const autoRetries = new Map<string, number>();

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function networkReady(): Promise<boolean> {
  const state = await Network.getNetworkStateAsync();
  if (!state.isConnected) return false;
  if (getMobileSettings().wifiOnly) return state.type === Network.NetworkStateType.WIFI;
  return true;
}

export const useDownloadStore = create<DownloadState>((set, get) => {
  function update(trackId: string, patch: Partial<DownloadJob>) {
    set((s) => (s.jobs[trackId] ? { jobs: { ...s.jobs, [trackId]: { ...s.jobs[trackId], ...patch } } } : {}));
  }

  function forget(trackId: string) {
    set((s) => {
      const jobs = { ...s.jobs };
      delete jobs[trackId];
      return { jobs };
    });
  }

  function park(item: PendingItem, reason: string) {
    if (!parked.some((p) => p.track.id === item.track.id)) parked.push(item);
    update(item.track.id, { status: "waiting", error: reason });
    if (listening) return;
    listening = true;
    // Ağ geri gelince ya da "yalnız Wi-Fi" kapatılınca bekleyenleri kuyruğa geri al.
    const resume = () =>
      void networkReady().then((ok) => {
        if (!ok || !parked.length) return;
        pending.push(...parked.splice(0));
        for (const p of pending) update(p.track.id, { status: "queued", error: undefined });
        net.remove();
        offSettings();
        listening = false;
        void drain();
      });
    const net = Network.addNetworkStateListener(resume);
    const offSettings = useMobileSettings.subscribe((s, prev) => {
      if (s.wifiOnly !== prev.wifiOnly) resume();
    });
  }

  /** Geçici hatayı biraz sonra kendiliğinden yeniden dene; hak bittiyse `false`. */
  function scheduleRetry(item: PendingItem, reason: string): boolean {
    const id = item.track.id;
    const n = autoRetries.get(id) ?? 0;
    if (n >= RETRY_DELAYS_MS.length) return false;
    autoRetries.set(id, n + 1);
    update(id, { status: "waiting", error: `${reason} · ${t("m.dl.retrySoon")}` });
    setTimeout(() => {
      // Bu arada kullanıcı yeniden denediyse, kaldırdıysa ya da iş ağ bekliyorsa dokunma.
      if (get().jobs[id]?.status !== "waiting") return;
      if (pending.some((p) => p.track.id === id) || parked.some((p) => p.track.id === id)) return;
      update(id, { status: "queued", error: undefined });
      pending.push(item);
      void drain();
    }, RETRY_DELAYS_MS[n]);
    return true;
  }

  async function drain(): Promise<void> {
    if (running) return;
    running = true;
    holdAwake("download", true);
    let wifiWarned = false;
    try {
      while (pending.length) {
        const item = pending.shift()!;
        const { track } = item;

        // ⭐ Veri kotası: varsayılan olarak yalnız Wi-Fi'da (MOBILE.md §1).
        // Ön indirme HER ZAMAN yalnız Wi-Fi'da ve beklemeye alınmaz (kullanıcı istemedi).
        const net = await Network.getNetworkStateAsync();
        const onWifi = net.type === Network.NetworkStateType.WIFI;
        if (item.speculative && !onWifi) {
          forget(track.id); // kullanıcı istemedi: iz bırakma (satırda uyarı ikonu çıkmasın)
          continue;
        }
        if (!net.isConnected || (getMobileSettings().wifiOnly && !onWifi)) {
          park(item, net.isConnected ? t("m.dl.waitingWifi") : t("m.dl.waitingNetwork"));
          if (net.isConnected && !wifiWarned) {
            wifiWarned = true; // toplu indirmede 50 kez aynı uyarı çıkmasın
            useToastStore.getState().show(t("m.dl.wifiOnly"), "info");
          }
          continue;
        }

        update(track.id, { status: "running", progress: 0, error: undefined });
        let lastTick = 0;
        holdCpu("download", CPU_HOLD_MS);
        const ctl = new AbortController();
        let finished = () => {};
        active = { item, ctl, done: new Promise<void>((r) => (finished = r)) };
        try {
          await downloadTrack(track, {
            // İnerken "İndir"e basılırsa `item` kalıcıya yükselir → bitişte okunur.
            permanent: () => item.permanent,
            signal: ctl.signal,
            quality: useSettingsStore.getState().audioQuality,
            onProgress: (p) => {
              // İlerlemeyi saniyede ~4 kez yay: her MB'de store güncellemek listeyi yoruyor.
              const now = Date.now();
              if (now - lastTick < 250 && p.ratio < 1) return;
              lastTick = now;
              update(track.id, { progress: p.ratio });
            },
          });
          update(track.id, { status: "done", progress: 1 });
          autoRetries.delete(track.id);
          if (item.permanent) set((s) => ({ downloaded: new Set(s.downloaded).add(track.id) }));
          // Kazanç şimdi ölçülsün: sonradan çevrimdışı çalınca eşitleme tahmine kalmasın.
          void currentSourceId(track.id).then((id) => premeasure(track.id, id ?? track.sourceId));
          // Kota aşıldıysa en eski GEÇİCİ önbellek dosyaları budanır; indirilenler korunur.
          const limit = useSettingsStore.getState().cacheLimitGb * 1024 * 1024 * 1024;
          const { removed } = await pruneCache(limit);
          if (removed) console.log(`[indirme] LRU budama: ${removed} dosya silindi`);
        } catch (e) {
          // Kullanıcı kaldırdı: iz ve uyarı bırakma, `remove()` gerisini temizler.
          if (e instanceof DownloadCancelledError) continue;
          if (!item.speculative && isNetworkError(e)) {
            // Bağlantı koptu: iş kaybolmasın, ağ gelince kaldığı yerden sürer.
            console.warn(`[indirme] ${track.title}: ağ bekleniyor (${errorText(e)})`);
            park(item, t("m.dl.waitingNetwork"));
            continue;
          }
          if (item.speculative) {
            forget(track.id);
            console.warn(`[önden indirme] ${track.title}: ${errorText(e)}`);
            continue;
          }
          // ⚠️ Nedeni yazılmıyordu: kullanıcı raporunda yalnız "İndirilemedi: <başlık>"
          // vardı, neden yoktu. Log (rapora girer) + bildirime kısa, okunur neden.
          console.warn(`[indirme] ${track.title} (${track.sourceId}) indirilemedi:`, errorText(e));
          if (e instanceof NoPlayableVersionError) {
            // Otomatik arama doğrulanmış sürüm bulamadı: yeniden denemek boşuna,
            // kullanıcıya seçtir ("kesin indirme" yolu — kullanıcı isteği).
            const reason = t("m.dl.noVersion", { why: t(`m.dl.why.${e.kind}` as const) });
            update(track.id, { status: "failed", error: reason, needsPick: true });
            useToastStore.getState().show(`${t("toast.downloadFailed", { title: track.title })} — ${reason}`, "error", {
              label: t("m.version.pick"),
              fn: () => useVersionPicker.getState().open(track, { download: true }),
            });
            continue;
          }
          const kind = unavailableKind(e);
          const reason = kind ? t(`m.dl.why.${kind}` as const) : shortReason(e);
          if (scheduleRetry(item, reason)) continue;
          update(track.id, { status: "failed", error: reason, needsPick: false });
          useToastStore.getState().show(`${t("toast.downloadFailed", { title: track.title })} — ${reason}`, "error");
        } finally {
          active = null;
          finished();
        }
      }
    } finally {
      running = false;
      holdAwake("download", false);
      releaseCpu("download"); // iş bitti: süre dolana dek (5 dk) boşuna uyanık kalmasın
    }
  }

  return {
    jobs: {},
    downloaded: new Set(),

    refresh: async () => {
      try {
        set({ downloaded: new Set(await downloadedIds()) });
      } catch (e) {
        console.warn("[indirme] liste okunamadı:", e);
      }
    },

    enqueue: async (track, opts = {}) => {
      // Yerel dosya zaten diskte; başka cihazın yerel dosyası ise indirilemez.
      if (track.source === "local") {
        if (!opts.speculative) useToastStore.getState().show(t("m.dl.local"), "info");
        return;
      }
      const permanent = opts.permanent ?? true;
      if (permanent && get().downloaded.has(track.id)) return;
      const existing = get().jobs[track.id];
      if (existing && (existing.status === "running" || existing.status === "queued" || existing.status === "waiting")) {
        // Spekülatif iş bekliyorsa ve kullanıcı açıkça istediyse kalıcıya yükselt.
        // ⛔ BUG'DI: inmekte olan iş `pending`'den çıkmış olduğu için bulunamıyor,
        // "İndir" isteği kayboluyor, dosya geçici kalıp budanıyordu.
        const p =
          pending.find((x) => x.track.id === track.id) ??
          parked.find((x) => x.track.id === track.id) ??
          (active?.item.track.id === track.id ? active.item : undefined);
        if (p && permanent) {
          p.permanent = true;
          p.speculative = false;
          update(track.id, { speculative: false });
        }
        return;
      }
      set((s) => ({
        jobs: { ...s.jobs, [track.id]: { track, progress: 0, status: "queued", speculative: !!opts.speculative } },
      }));
      pending.push({ track, permanent, speculative: opts.speculative ?? false });
      void drain();
    },

    prefetch: (tracks) => {
      const wanted = new Set(tracks.map((x) => x.id));
      for (let i = pending.length - 1; i >= 0; i--) {
        if (!pending[i].speculative) continue;
        const [{ track }] = pending.splice(i, 1);
        if (!wanted.has(track.id)) forget(track.id);
      }
      tracks.forEach((track, i) => {
        const job = get().jobs[track.id];
        // Kullanıcının kendi indirmesi ya da şu an inen: dokunma.
        if (job && !job.speculative && job.status !== "done" && job.status !== "failed") return;
        if (active?.item.track.id === track.id) return;
        set((s) => ({ jobs: { ...s.jobs, [track.id]: { track, progress: 0, status: "queued", speculative: true } } }));
        const item = { track, permanent: false, speculative: true };
        if (i === 0) pending.unshift(item);
        else pending.push(item);
      });
      void drain();
    },

    enqueueMany: async (tracks) => {
      let n = 0;
      for (const tr of tracks) {
        if (tr.source === "local" || get().downloaded.has(tr.id)) continue;
        await get().enqueue(tr, { permanent: true, speculative: false });
        n++;
      }
      return n;
    },

    remove: async (trackId) => {
      // ⛔ BUG'DI: süren iş iptal edilmiyordu; kaldırılan parça bitince geri geliyordu.
      for (const list of [pending, parked]) {
        const at = list.findIndex((p) => p.track.id === trackId);
        if (at >= 0) list.splice(at, 1);
      }
      autoRetries.delete(trackId);
      if (active?.item.track.id === trackId) {
        const { ctl, done } = active;
        ctl.abort();
        await done; // dosya hâlâ yazılırken silme
      }
      await removeDownload(trackId);
      set((s) => {
        const downloaded = new Set(s.downloaded);
        downloaded.delete(trackId);
        const jobs = { ...s.jobs };
        delete jobs[trackId];
        return { downloaded, jobs };
      });
    },

    retry: (trackId) => {
      const job = get().jobs[trackId];
      if (!job || job.status === "running" || job.status === "queued") return;
      const at = parked.findIndex((p) => p.track.id === trackId);
      if (at >= 0) parked.splice(at, 1);
      autoRetries.delete(trackId);
      set((s) => ({
        jobs: { ...s.jobs, [trackId]: { ...job, status: "queued", error: undefined, progress: 0, needsPick: false } },
      }));
      pending.push({ track: job.track, permanent: true, speculative: false });
      void drain();
    },

    clearFailed: () =>
      set((s) => ({
        jobs: Object.fromEntries(Object.entries(s.jobs).filter(([, j]) => j.status !== "failed")),
      })),

    replaceVersion: async (track, sourceId, download) => {
      const job = get().jobs[track.id];
      if (job?.status === "running") return; // yazılan dosyanın altından silme
      const wasDownloaded = get().downloaded.has(track.id);
      for (const list of [pending, parked]) {
        const at = list.findIndex((p) => p.track.id === track.id);
        if (at >= 0) list.splice(at, 1);
      }
      autoRetries.delete(track.id);
      await removeDownload(track.id);
      set((s) => {
        const downloaded = new Set(s.downloaded);
        downloaded.delete(track.id);
        const jobs = { ...s.jobs };
        delete jobs[track.id];
        return { downloaded, jobs };
      });
      if (download || wasDownloaded || (job && !job.speculative)) {
        await get().enqueue({ ...track, sourceId }, { permanent: true });
      }
    },
  };
});

// ── Bekleyen indirmeler uygulama kapansa da kaybolmaz ───────────────────────
// ⛔ BUG'DI: sıra yalnız bellekteydi; "Tümünü indir" sürerken Android süreci
// öldürünce kalan şarkılar sessizce unutuluyordu.
const QUEUE_KEY = "resonance.downloadQueue";
const SAVE_DELAY_MS = 500;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function unfinished(jobs: Record<string, DownloadJob>): Track[] {
  return Object.values(jobs)
    .filter((j) => !j.speculative && (j.status === "queued" || j.status === "running" || j.status === "waiting"))
    .map((j) => j.track);
}

/** Açılışta: önceki oturumdan kalan indirmeleri sıraya al, sonraki değişiklikleri sakla. */
export async function restoreDownloadQueue(): Promise<void> {
  const store = (globalThis as { localStorage?: Storage }).localStorage;
  let saved: Track[] = [];
  try {
    const parsed = JSON.parse(store?.getItem(QUEUE_KEY) ?? "[]") as unknown;
    if (Array.isArray(parsed)) saved = parsed as Track[];
  } catch {
    /* bozuk kayıt: boş say */
  }
  let last = saved.map((tr) => tr.id).join();
  useDownloadStore.subscribe((s, prev) => {
    if (s.jobs === prev.jobs || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const left = unfinished(useDownloadStore.getState().jobs);
      const key = left.map((tr) => tr.id).join();
      if (key === last) return; // yalnız ilerleme değişti
      last = key;
      store?.setItem(QUEUE_KEY, JSON.stringify(left));
    }, SAVE_DELAY_MS);
  });
  if (saved.length) await useDownloadStore.getState().enqueueMany(saved);
}
