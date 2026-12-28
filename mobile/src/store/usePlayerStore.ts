import * as Network from "expo-network";
import { AppState } from "react-native";
import TrackPlayer, { State } from "react-native-track-player";
import { create } from "zustand";

import { heardAt, noteHeard } from "../audio/heardAt";
import { pauseCount, setWantPlaying, wantsPlayback } from "../audio/intent";
import * as engine from "../audio/player";
import { reachedEnd } from "../audio/earlyEnd";
import { useSleepTimer } from "../audio/sleepTimer";
import { invalidateUrl, prewarmUrls } from "../audio/urlCache";
import type { RemoteQueue } from "../lib/deviceQueue";
import { loadDiscoverySession, saveDiscoverySession, type DiscoverySession } from "../lib/discoverySession";
import { holdCpu, releaseCpu } from "../lib/cpuHold";
import { cachedPath, isNetworkError } from "../lib/downloads";
import { offlineMix } from "../lib/offlineMix";
import { recordPlay } from "../lib/history";
import { t } from "../lib/i18n.mobile";
import { isPlayableHere } from "../lib/localAudio";
import { premeasure } from "../lib/loudness";
import { classifyExit, listenContext, type ListenExit } from "../lib/learning";
import { loadMood } from "../lib/mood";
import { PREF_MORE, setArtistPref } from "../lib/prefs";
import { recommendInPlayer } from "../lib/listRecommend";
import { getPlaylistPrefs } from "../lib/playlistPrefs";
import { getPlaylistStyle, invalidatePlaylistTaste, isRealPlaylist } from "../lib/playlistProfile";
import { afterExit, NO_STREAK } from "../lib/skipStreak";
import { whenOnline } from "../lib/whenOnline";
import { newerResumePosition } from "../lib/resumePos";
import { onRelinked } from "../lib/relink";
import { onMetaFilled } from "../lib/repairTracks";
import { getMobileSettings } from "../lib/mobileSettings";
import {
  recordRecommended,
  shuffleArray,
  songCore,
  SourcesUnreachable,
  type Recommendation,
} from "../lib/recommender";
import type { QueueItem, RepeatMode, ShuffleMode, Track } from "../types";
import { decideNext, spreadByArtist, weightedShuffle } from "./queueLogic";
import { useConnection } from "./useConnection";
import { useDownloadStore } from "./useDownloadStore";
import { useSettingsStore } from "./useSettingsStore";
import { useToastStore } from "./useToastStore";

/**
 * Oynatma kuyruğu — masaüstündeki `usePlayerStore.ts`'in mobil karşılığı.
 * Kuyruk kararları (sıradaki hangisi, tekrar, karışık, radyo beslemesi, sinyal
 * kaydı) BURADA; ses motoru (`audio/player.ts`) yalnız "çal/hazırla" der.
 *
 * ⚠️ Masaüstündeki yarış-koşulu dersleri (CLAUDE.md gotcha #6–#10) burada da
 * geçerli: motor her yüklemeye token verir, geç dönen eski çağrı durumu EZMEZ.
 */

type KarmaTrack = Track & { karma?: number };
/** Öneriden gelen alanlar (gerekçe, tohum) kuyrukta KORUNUR. */
export type QueueSource = Track & Partial<Pick<Recommendation, "reason" | "seedArtist" | "recSource" | "isProbe">>;


interface PlayerState {
  current: QueueItem | null;
  queue: QueueItem[];
  index: number;
  /** Yükleniyor (adres çözümü / tampon). */
  loading: boolean;
  error: string | null;
  shuffleMode: ShuffleMode;
  repeat: RepeatMode;

  /** Liste bitince/araya öneriyle beslenen "radyo" (Keşfet ve akıllı karışık). */
  radioActive: boolean;
  radioPlaylistId: string | null;
  skippedRecIds: Set<string>;
  /** Keşif partisi hazırlanıyor (düğmeler bekleme gösterir). */
  discovering: boolean;
  /** Bu partiyi getiren tohum sanatçılar — "başka tarz" bunları dışlar. */
  discoverySeedArtists: string[];
  discoveryFilters: string[];
  /** ⭐ TARZ KİLİDİ: yeni partiler ağırlıklı bu sanatçıdan beslenir. */
  lockedSeedArtist: string | null;
  /**
   * Açılışta geri yüklenen ama henüz motora yüklenmemiş kuyruğun konumu (ms).
   * Oynat'a basınca buradan başlar; ilerleme çubuğu da bunu gösterir.
   */
  pendingStartMs: number;
  /**
   * ⭐ Kenara konmuş keşif partisi: Keşfet çalarken listeden/aramadan başka bir
   * şey açılınca parti kaybolmaz, burada bekler (`lib/discoverySession.ts`).
   */
  savedDiscovery: DiscoverySession | null;

  playNow: (track: QueueSource, queue?: QueueSource[], playlistId?: string, startMs?: number) => Promise<void>;
  /** Kenara konmuş keşfi kaldığı şarkıdan (ya da `index`'teki şarkıdan) sürdür. */
  resumeDiscovery: (index?: number) => Promise<void>;
  /** Saf rastgele çalma (öneri serpiştirmesi YOK). */
  playShuffled: (tracks: Track[], playlistId?: string) => Promise<void>;
  /** Karma ağırlıklı karışık + araya öneriler + sürekli besleme. */
  startSmartShuffle: (tracks: KarmaTrack[], playlistId: string) => Promise<void>;
  startDiscovery: (opts?: { force?: boolean; filters?: string[]; lockedSeedArtist?: string | null }) => Promise<void>;
  rerollDiscovery: () => Promise<void>;
  /** "Böyle devam et": çalanı bozmadan SIRADAKİLERİ bu tarza çevirir. */
  moreLikeThis: (item: QueueItem) => Promise<void>;
  setDiscoveryFilters: (ids: string[]) => void;
  setLockedSeedArtist: (artist: string | null) => void;
  toggle: () => Promise<void>;
  next: (reason?: ListenExit) => Promise<void>;
  previous: () => Promise<void>;
  jumpTo: (index: number) => Promise<void>;
  removeFromQueue: (uid: string) => void;
  moveInQueue: (from: number, to: number) => void;
  clearUpcoming: () => void;
  reshuffleUpcoming: () => void;
  /** Sıraya ekle: hemen sonra ya da en sona. */
  enqueue: (track: QueueSource, where: "next" | "end") => void;
  cycleShuffle: () => void;
  cycleRepeat: () => void;
  /** ⭐ Çapraz cihaz devam: başka cihazdaki kuyruğu DURAKLATILMIŞ kurar. */
  adoptRemoteQueue: (remote: RemoteQueue) => Promise<void>;
  /** Kapat-aç: son kuyruğu (Keşfet'se tamamını) duraklatılmış geri yükler. */
  restore: () => void;
  /** Sıradaki kararını etkileyen bir şey değişti (uyku, ayar) → hazırlığı yenile. */
  refreshUpcoming: () => void;
  /** Çalan parçanın kaynağı koptu: taze adresle aynı yerden. Ağ yoksa bekler, parça bozuksa atlar. */
  reconnect: (positionMs: number) => Promise<void>;
  /**
   * Liste tarzı değişti: bu liste şu an önerili çalıyorsa sıradaki önerileri at ve
   * yeni tarzla yeniden serpiştir. Çalıyorsa `true`.
   */
  restylePlaylist: (playlistId: string) => boolean;
}

/** Keşfet oturumunun sanal liste kimliği — masaüstüyle AYNI değer. */
export const DISCOVERY_ID = "__discovery__";
const WEEKLY_ID = "smart:discoverWeek";

/**
 * Radyoda ileride tutulacak parça sayısı. Masaüstünde 20; mobilde DÜŞÜK:
 * her öneri partisi radyo istekleri demek, her istek pil + veri (MOBILE.md §7).
 */
const TARGET_QUEUE_AHEAD = 10;
/** Art arda bu kadar parça çalınamazsa atlamayı bırak (sonsuz atlama olmasın). */
const MAX_CONSECUTIVE_ERRORS = 3;

// Oturum belleği: aynı şarkı (ve aynı şarkının başka kaydı) tekrar gelmesin.
// ⚠️ `excludeIds` TEK BAŞINA YETMEZ — aynı şarkının farklı yüklemesinin id'si
// farklıdır; `songCore` çekirdeği bunu yakalar (CLAUDE.md).
const recommendedThisSession = new Set<string>();
const recommendedCoresThisSession = new Set<string>();

/** Beslemenin başladığı kuyruk nesli; eski neslin beslemesi yenisini bekletmez. */
let refilling: number | null = null;
/**
 * ⭐ KUYRUK NESLİ: sıradakiler baştan kurulunca artar (yeni çalma, yeni keşif, başka tarz…).
 * Hazırlanması saniyeler süren öneri, başladığı nesil geçtiyse uygulanmaz.
 * ⛔ BUG'DI: geç biten Keşfet o arada seçilen şarkıyı eziyor, eski tarzın beslemesi
 * yeni sıraya karışıyordu. Şarkı geçişi nesli DEĞİŞTİRMEZ.
 */
let epoch = 0;

/** Her yüklemede artar: geç dönen hata işleyicisi yeni seçimi bozmasın. */
let startSeq = 0;
/** Besleme bitince çalmaya devam isteği, istendiği andaki durumla. */
let playWhenRefilled: { pauses: number; seq: number } | null = null;
const askToPlay = () => ({ pauses: pauseCount(), seq: startSeq });
/** Ortasından başlatılan öğe: burada ses duyulana dek konumu bu telefonun dinlemesi değildir. */
let carriedUid: string | null = null;
/** Çıkışı yazılmış ama hâlâ ekranda duran öğe (öneri bekleniyor): ikinci basış yeniden yazmasın. */
let leftUid: string | null = null;
let lastPrevAt: number | null = null;
/** Keşfet'te üst üste geçilen öneriler (ortak kural: `lib/skipStreak.ts`). */
let streak = NO_STREAK;
const STYLE_OFFER_MS = 10_000;
let consecutiveErrors = 0;
let loadingSince = 0;
/** Karışık açılmadan önceki sıra (uid'ler) — kapanınca geri dönülür. */
let preShuffleOrder: string[] | null = null;

/** Çalan başa, diğerleri bir kez karıştırılmış; eski sıra saklanır. */
function shuffledAround(queue: QueueItem[], current: QueueItem | null | undefined): { queue: QueueItem[]; index: number } {
  if (!current || queue.length < 2) return { queue, index: Math.max(0, queue.findIndex((i) => i.uid === current?.uid)) };
  preShuffleOrder = queue.map((i) => i.uid);
  const others = shuffleArray(queue.filter((i) => i.uid !== current.uid));
  return { queue: [current, ...others], index: 0 };
}

/** Karışık öncesi sıraya dön; sonradan eklenenler (öneriler) çalanın önünde kalır. */
function restoreOrder(queue: QueueItem[], current: QueueItem | null | undefined): QueueItem[] {
  const order = preShuffleOrder;
  preShuffleOrder = null;
  if (!order || !current) return queue;
  const pos = new Map(order.map((uid, i) => [uid, i]));
  const known = queue.filter((i) => pos.has(i.uid)).sort((a, b) => pos.get(a.uid)! - pos.get(b.uid)!);
  const extra = queue.filter((i) => !pos.has(i.uid));
  return [...extra, ...known];
}
/** Keşfet açılışta önden hazırlanır (Wi-Fi'da) → düğmeye basınca anında başlar. */
let discoveryPrewarm: Recommendation[] | null = null;
let prewarming = false;

// `recordOutgoing`/`afterStart` store kapanışının içinde; track-player olayları
// (doğal geçiş) için ince köprü. ⚠️ `create()` bunları çağırmadan ÖNCE tanımlı
// olmalı (TDZ) — bu yüzden store'dan yukarıda.
let recordNaturalEnd: (positionMs: number, durationMs: number) => void = () => {};
let finishStart: () => void = () => {};

let uidSeq = 0;
const newUid = (id: string) => `${id}#${Date.now().toString(36)}${(uidSeq++).toString(36)}`;

function toItem(t: QueueSource, playlistId?: string): QueueItem {
  return {
    id: t.id,
    source: t.source,
    sourceId: t.sourceId,
    title: t.title,
    artist: t.artist,
    album: t.album,
    durationMs: t.durationMs,
    thumbnail: t.thumbnail,
    addedAt: t.addedAt,
    uid: newUid(t.id),
    playlistId,
    isRecommendation: !!t.reason,
    recReason: t.reason,
    recSource: t.recSource,
    seedArtist: t.seedArtist,
    isProbe: t.isProbe,
  };
}

/** @param filtered Filtreli Keşfet'in önerisi mi? Çıkışta başka filtre seçili olabilir; işaret şarkıda durur. */
function toRecItem(r: Recommendation, playlistId: string, filtered = false): QueueItem {
  return { ...toItem(r, playlistId), isRecommendation: true, filtered };
}

/** Saklanan ya da devralınan kuyruk: yeni kimlik; eski sürümün kaydında filtre işareti yoktur. */
function revive(queue: QueueItem[], filters: string[] = []): QueueItem[] {
  return queue.map((i) => ({
    ...i,
    uid: newUid(i.id),
    filtered: i.isRecommendation ? (i.filtered ?? filters.length > 0) : undefined,
  }));
}

/**
 * Sıradaki hazırlanamadıysa yeniden deneme aralıkları (sonuncusu tekrarlanır).
 * ⛔ BUG'DI (ölçüldü): tek kısa kopma yetiyordu; bağlantı saniyeler sonra dönse de şarkı
 * bitene dek yeniden denenmiyor, geçişte sessizlik oluyordu.
 */
const PREPARE_RETRY_MS = [4000, 10_000, 20_000, 30_000];
/**
 * Yüklenirken ExoPlayer'ın uyanık kilidi yok (ölçüldü: şarkı bitince hiçbir kilit kalmıyor)
 * → ekran kapalıysa işlemci uyuyup müzik orada kalabilirdi. Adres sınırı 20 sn + hata yolu.
 */
const LOAD_HOLD_MS = 60_000;

/** Art arda çok hatada sıradakini denemeden önce bekleme. */
const RETRY_PAUSE_MS = 8000;

function withDeadline<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);
}

/**
 * Ağsız çalınabilecek sıradaki öğe: telefondaki dosya, kalıcı indirilen ya da
 * önbellekteki (önden indirilmiş) parça. Önbellek sorgusu en çok 15 öğe için yapılır.
 * ⛔ BUG'DI: hiçbirinde 15 öğeden ileri bakılmıyordu; uzun listede daha ilerideki
 * indirilmiş şarkı bulunmayıp müzik susuyordu.
 */
const CACHE_LOOKAHEAD = 15;
async function nextReadyOffline(queue: QueueItem[], from: number): Promise<number | null> {
  const downloaded = useDownloadStore.getState().downloaded;
  for (let k = 1; k < queue.length; k++) {
    const at = (from + k) % queue.length;
    const cand = queue[at];
    if (isPlayableHere(cand) || downloaded.has(cand.id)) return at;
    if (k <= CACHE_LOOKAHEAD && cand.source !== "local" && (await cachedPath(cand.id).catch(() => null))) return at;
  }
  return null;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const usePlayerStore = create<PlayerState>((set, get) => {
  // ── iç yardımcılar (store'a erişir) ─────────────────────────────────────

  /**
   * Biten ya da geçilen parçanın dinlemesi. Ne anlama geldiğine ORTAK ÇEKİRDEK karar verir
   * (`learning/listen.ts`, docs/LEARNING.md): yanlış tuş, gezinme ve çalma hatası zevk değildir.
   */
  function recordOutgoing(why: ListenExit, positionMs: number, durationMs: number): void {
    const cur = get().current;
    if (!cur || cur.uid === leftUid) return;
    // Akışı koptuğu için yarıda biten şarkı "bitti" ya da "geçildi" değil, çalma hatasıdır.
    const reason = why === "ended" && !reachedEnd(positionMs / 1000, durationMs / 1000) ? "error" : why;
    const verdict = classifyExit({
      reason,
      positionMs,
      durationMs,
      sincePrevMs: lastPrevAt === null ? null : Date.now() - lastPrevAt,
      isRec: !!cur.isRecommendation,
    });
    // Çalınamayan öneri de bu oturumda geri gelmesin (zevke yazılmaz).
    if (verdict.skipped || (reason === "error" && !verdict.record && cur.isRecommendation)) {
      set({ skippedRecIds: new Set(get().skippedRecIds).add(cur.id) });
    }
    noteSkips(cur, verdict);
    if (!verdict.record) return;

    const listId = isRealPlaylist(cur.playlistId) ? cur.playlistId : null;
    // Haftalık Keşif liste gibi çalınır ama şarkılarını motor seçti → öneridir.
    const isRec = !!cur.isRecommendation || cur.playlistId === WEEKLY_ID;
    const context = listenContext({
      filteredDiscovery: !!cur.filtered,
      isolatedList: !!listId && getPlaylistStyle(listId).isolate,
      virtualList: !!cur.playlistId && cur.playlistId !== DISCOVERY_ID,
      isRec,
    });
    void recordPlay(cur, positionMs, context, listId, { isRec, seedArtist: cur.seedArtist }, heardAt(cur.uid) ?? undefined)
      .then(async () => {
        // Liste zevki ve oturum modu bu kayıttan türetilir → sıradaki öneri taze hesaplasın.
        if (listId) invalidatePlaylistTaste(listId);
        if (verdict.mood) await loadMood();
      })
      .catch((e) => console.warn("[geçmiş] yazılamadı:", e));
  }

  /** Keşfet'te üst üste geçiliyorsa sıradakileri değiştirmeyi ÖNERİR; kendisi değiştirmez. */
  function noteSkips(cur: QueueItem, verdict: { record: boolean; skipped: boolean }): void {
    if (!inDiscovery(get()) || !cur.isRecommendation) {
      streak = { ...streak, count: 0 };
      return;
    }
    const next = afterExit(streak, verdict, Date.now());
    // Ekran kapalıyken ya da ağ yokken teklif görülmez/işe yaramaz: hakkı harcanmasın.
    if (next.offer && (AppState.currentState !== "active" || useConnection.getState().offline)) return;
    streak = next.streak;
    if (!next.offer) return;
    useToastStore
      .getState()
      .show(
        t("discover.offerStyle"),
        "info",
        { label: t("discover.changeStyle"), fn: () => void get().rerollDiscovery() },
        STYLE_OFFER_MS
      );
  }

  /**
   * Çalanın gerçekten DUYULAN kısmı. `current` yeni şarkıya hemen geçer, ses ise adres
   * çözülene dek eskisinde kalır.
   * ⛔ BUG'DI: o arada başka şarkıya dokununca eski şarkının konumu yenisine yazılıyordu.
   */
  async function heard(): Promise<{ positionMs: number; durationMs: number }> {
    const { current, pendingStartMs } = get();
    if (!current) return { positionMs: 0, durationMs: 0 };
    if (engine.loadedItemUid() !== current.uid) {
      // Süreç ölmeden ya da bağlantı kopmadan önce dinlenen kısım çıkışta yazılsın.
      return { positionMs: heardAt(current.uid) === null ? 0 : pendingStartMs, durationMs: current.durationMs };
    }
    // Devralındı ama ses gelmeden geçildi: konum başka cihazın (ya da önceki kaydın) dinlemesidir.
    if (current.uid === carriedUid && heardAt(current.uid) === null) return { positionMs: 0, durationMs: current.durationMs };
    const p = await TrackPlayer.getProgress().catch(() => ({ position: 0, duration: 0 }));
    return {
      positionMs: Math.round(p.position * 1000),
      durationMs: p.duration > 0 ? Math.round(p.duration * 1000) : current.durationMs,
    };
  }

  /** Sıradaki öğenin konumu — "sonraki" ile boşluksuz hazırlık AYNI kararı versin. */
  function planNext(): { index: number } | "refill" | "stop" {
    const { queue, index, shuffleMode, repeat, radioActive, current } = get();
    // ⛔ BUG'DI (masaüstü v1.9.6'da düzeltildi): karışık modda her "sonraki"
    // RASTGELE İNDEKSE atlıyordu → aynı şarkı tekrar geliyor, bazıları hiç
    // çalmıyordu. Artık kuyruk karışık açılınca BİR KEZ karıştırılır ve SIRAYLA
    // çalınır; liste bitince (tekrar açıksa) yeniden karıştırılır.
    const plan = decideNext({
      length: queue.length,
      index,
      repeat,
      radioActive,
      behavior: useSettingsStore.getState().queueEndBehavior,
      recsAllowed: recsAllowed(),
    });
    if (plan !== "wrap") return plan;
    if (shuffleMode === "shuffle" && !radioActive && current && queue.length > 2) {
      const others = shuffleArray(queue.filter((i) => i.uid !== current.uid));
      set({ queue: [current, ...others], index: 0 });
      return { index: 1 };
    }
    return { index: 0 };
  }

  let prepareRetry: ReturnType<typeof setTimeout> | null = null;

  /** Sıradakini track-player kuyruğuna koy (boşluksuz geçiş). */
  function prepareNext(attempt = 0): void {
    if (prepareRetry) clearTimeout(prepareRetry);
    prepareRetry = null;
    const st = get();
    if (!st.current || engine.loadedItemUid() !== st.current.uid) return;
    // Tekrar-tek ve "şarkı bitince dur": kuyruk bitmeli ki olay gelsin.
    if (st.repeat === "one" || useSleepTimer.getState().afterTrack) {
      void engine.prepareUpcoming(null);
      return;
    }
    const plan = planNext();
    if (typeof plan === "string") {
      void engine.prepareUpcoming(null);
      return;
    }
    // `planNext` başa sararken kuyruğu yeniden karıştırabilir → güncel kuyruktan oku.
    const item = get().queue[plan.index];
    if (!item || item.uid === st.current.uid) return void engine.prepareUpcoming(null);
    void engine.prepareUpcoming({ item, index: plan.index }).then((ok) => {
      if (ok) return;
      const wait = PREPARE_RETRY_MS[Math.min(attempt, PREPARE_RETRY_MS.length - 1)];
      if (prepareRetry) clearTimeout(prepareRetry);
      prepareRetry = setTimeout(() => prepareNext(attempt + 1), wait);
    });
  }

  /** Bir parça çalmaya başladıktan sonra: hazırlık, besleme, ısıtma, ön indirme. */
  function afterStart(): void {
    const st = get();
    consecutiveErrors = 0;
    prepareNext();
    if (st.radioActive && st.queue.length - st.index - 1 < TARGET_QUEUE_AHEAD) void refillRadio(false);
    // Adres ısıtma ucuz (meta veri) — sıradaki birkaç parça anında başlasın.
    const ahead = st.queue.slice(st.index + 2, st.index + 5).filter((i) => i.source !== "local");
    if (ahead.length) void prewarmUrls(ahead.map((i) => i.sourceId));
    void prefetchNext();
  }

  /** Öğeyi motora yükle; hata olursa masaüstü gibi birkaç kez atla. */
  async function startAt(index: number, opts: { startMs?: number; autoplay?: boolean } = {}): Promise<void> {
    const item = get().queue[index];
    if (!item) return;
    loadingSince = Date.now();
    const mine = ++startSeq;
    const pausesBefore = pauseCount();
    // Bekçi (keepAlive) "kullanıcı çalmak istiyor"u bilsin — yükleme takılırsa kurtarır.
    if (opts.autoplay !== false) {
      setWantPlaying(true);
      holdCpu("load", LOAD_HOLD_MS);
    }
    leftUid = null;
    carriedUid = opts.startMs ? item.uid : null;
    // Konum yükleme bitene dek durur: yeniden deneme baştan başlamasın, çubuk 0'a düşmesin.
    set({ index, current: item, loading: true, error: null, pendingStartMs: opts.startMs ?? 0 });
    try {
      const ok = await engine.startItem(item, opts);
      if (!ok) return; // daha yeni bir yükleme başladı
      releaseCpu("load");
      set({ loading: false, pendingStartMs: 0 });
      afterStart();
    } catch (e) {
      if (get().current?.uid !== item.uid) return;
      console.error("[player] çalınamadı:", item.title, errorText(e));
      if (opts.autoplay === false) {
        void engine.silenceStale();
        set({ loading: false, error: errorText(e) });
        return;
      }
      // ⭐ KULLANICI İSTEĞİ: "ben durdurmadan müzik durmasın; yükleyemiyorsa
      // sıradaki yüklenebilen şarkıya geçsin". Sıra:
      //  1. Ağ sorunuysa (çevrimdışı/zaman aşımı) sırada ÖNBELLEKTE/İNDİRİLMİŞ parça
      //     varsa ona geç (önden indirilen sıradaki şarkı çoğu zaman hazırdır).
      //  2. Gerçekten çevrimdışıysa bağlantı gelince aynı yerden devam.
      //  3. Parça hatasıysa sıradakine geç; art arda çok hata olursa DURMA —
      //     kısa bekle, sonra sıradakiyle sür. Yalnız kuyruğun tamamı denendiyse dur.
      // ⚠️ Ağ durumu sorgusu emülatörde 45 sn sürebildi → 2.5 sn sınır; yoksa hata
      // yolunun kendisi müziği uzun süre sessiz bırakıyordu.
      const netErr = isNetworkError(e);
      const offline =
        netErr &&
        (await withDeadline(Network.getNetworkStateAsync(), 2500)
          .then((n) => !n || !n.isConnected || n.isInternetReachable === false || /unknownhost|resolve host/i.test(errorText(e)))
          .catch(() => true));
      const cached = netErr && !!(await cachedPath(item.id));
      const k = netErr && !cached ? await nextReadyOffline(get().queue, get().index) : null;
      // ⛔ BUG'DI: ağ durumu sorulurken seçilen yeni şarkı susturuluyor ya da atlanıyordu;
      // o arada basılan duraklat da yok sayılıyordu.
      if (mine !== startSeq || get().current?.uid !== item.uid) return;
      if (pauseCount() !== pausesBefore) {
        void engine.silenceStale();
        releaseCpu("load");
        set({ loading: false, error: offline ? t("m.player.offline") : errorText(e), pendingStartMs: opts.startMs ?? 0 });
        return;
      }
      if (netErr && !cached) {
        if (k !== null) {
          console.log(`[player] ağ sorunu — hazır parçaya geçiliyor: ${get().queue[k].title}`);
          useToastStore.getState().show(t("m.player.offlineJump"), "info");
          const { positionMs, durationMs } = await heard();
          recordOutgoing("error", positionMs, durationMs);
          await startAt(k);
          return;
        }
        if (offline) {
          void engine.silenceStale();
          releaseCpu("load"); // buradan sonra kilidi bağlantı bekleme tutar
          set({ loading: false, error: t("m.player.offline"), pendingStartMs: opts.startMs ?? 0 });
          whenOnline(() => {
            const now = get();
            if (wantsPlayback() && now.current?.uid === item.uid && engine.loadedItemUid() !== item.uid && !now.loading) {
              console.log("[player] bağlantı geldi — kaldığı yerden devam");
              void startAt(now.index, { startMs: now.pendingStartMs });
            }
          });
          return;
        }
      }
      consecutiveErrors++;
      const q = get().queue;
      if (q.length > 1 && consecutiveErrors <= Math.max(MAX_CONSECUTIVE_ERRORS, q.length)) {
        set({ loading: false });
        if (consecutiveErrors > MAX_CONSECUTIVE_ERRORS) {
          // Art arda çok hata: büyük olasılıkla ağ zayıf. Durmak yerine kısa bekle.
          console.warn(`[player] art arda ${consecutiveErrors} hata — ${RETRY_PAUSE_MS / 1000} sn sonra sıradaki deneniyor`);
          useToastStore.getState().show(t("m.player.weakNetwork"), "info");
          setTimeout(() => {
            const now = get();
            if (wantsPlayback() && now.current?.uid === item.uid && engine.loadedItemUid() !== item.uid && !now.loading) {
              void get().next("error");
            }
          }, RETRY_PAUSE_MS);
          return;
        }
        useToastStore.getState().show(t("player.trackFailed"), "error");
        await get().next("error");
        return;
      }
      // ⛔ "Yükleniyor"da ASILI KALMA (CLAUDE.md v1.8.8): durumu duraklatılmışa çek.
      void engine.silenceStale();
      set({ loading: false, error: errorText(e) });
      useToastStore.getState().show(`${t("m.player.playFailed")}: ${errorText(e)}`, "error");
      if (netErr) {
        // Her şey denendi ama sebep ağ: bağlantı düzelince kendiliğinden yeniden dene.
        whenOnline(() => {
          const now = get();
          if (wantsPlayback() && now.current?.uid === item.uid && engine.loadedItemUid() !== item.uid && !now.loading) {
            consecutiveErrors = 0;
            void startAt(now.index, { startMs: opts.startMs ?? 0 });
          }
        });
      }
    }
  }

  /**
   * Beslemeyi bekleyen "çalmaya devam" isteği hâlâ geçerli mi? O arada kullanıcı duraklattıysa
   * müzik kendiliğinden başlamaz, başka şarkı seçtiyse o şarkı atlanmaz.
   */
  function stillAsked(): boolean {
    const asked = playWhenRefilled;
    if (!asked) return false;
    if (asked.seq !== startSeq) return false;
    if (asked.pauses === pauseCount()) return true;
    releaseCpu("load");
    set({ loading: false });
    return false;
  }

  /**
   * Liste bittiğinde/araya öneri eklemek için radyoyu besler.
   * `playAfter`: kuyruk BİTTİĞİ için çağrıldıysa, besledikten sonra ilk yeni
   * öneriye geç (müzik durmasın).
   */
  async function refillRadio(playAfter: boolean): Promise<void> {
    if (refilling === epoch) {
      // ⛔ BUG'DI: arka plan beslemesi sürerken biten kuyruk burada sessizce duruyordu.
      if (playAfter) {
        playWhenRefilled = askToPlay();
        set({ loading: true });
        holdCpu("load", LOAD_HOLD_MS);
      }
      return;
    }
    const st = get();
    if (!st.radioActive && !playAfter) return;
    if (!recsAllowed()) return;
    // Ağ yokken her şarkıda sonuçsuz istek açılmasın; ağ dönünce ilk geçiş yine doldurur.
    if (!playAfter && useConnection.getState().offline) return;
    // Arama/tek parça bitince "öneriyle devam": liste yoksa Keşfet gibi beslenir.
    const playlistId = st.radioPlaylistId ?? st.current?.playlistId ?? DISCOVERY_ID;
    if (!st.radioActive || st.radioPlaylistId !== playlistId) {
      set({ radioActive: true, radioPlaylistId: playlistId });
    }
    const mine = epoch;
    refilling = mine;
    if (playAfter) {
      playWhenRefilled = askToPlay();
      set({ loading: true });
      holdCpu("load", LOAD_HOLD_MS);
    }
    try {
      const s = useSettingsStore.getState();
      const upcoming = st.queue.length - st.index - 1;
      const needed = Math.max(TARGET_QUEUE_AHEAD - upcoming, 5);
      const recs = await recommendInPlayer({
        playlistId,
        // Keşfet'te besleme de AYNI filtreyle devam etmeli; yoksa kuyruk
        // ilerledikçe seçtiğin tür sessizce kaybolurdu.
        filters: playlistId === DISCOVERY_ID ? get().discoveryFilters : undefined,
        lockedSeedArtist: playlistId === DISCOVERY_ID ? (get().lockedSeedArtist ?? undefined) : undefined,
        excludeIds: new Set([...get().queue.map((i) => i.id), ...get().skippedRecIds, ...recommendedThisSession]),
        excludeCores: buildExcludeCores(),
        limit: needed,
        useYouTube: s.recYouTube,
        useLibrary: s.recLibrary,
        halfLifeDays: s.karmaHalfLifeDays,
        record: playlistId !== DISCOVERY_ID, // Keşfet'te ancak kuyruğa girince yazılır
      });
      if (mine !== epoch) return;
      playAfter = playWhenRefilled !== null;
      if (!recs.length) {
        if (playAfter && stillAsked()) {
          setWantPlaying(false);
          releaseCpu("load");
          set({ loading: false });
          useToastStore.getState().show(t("rec.exhausted"), "info");
        }
        return;
      }
      rememberRecs(recs);
      const cur = get();
      if (!cur.radioActive || cur.radioPlaylistId !== playlistId) return;
      if (playlistId === DISCOVERY_ID) void recordRecommended(recs);
      const filtered = playlistId === DISCOVERY_ID && st.discoveryFilters.length > 0;
      const items = spreadByArtist(recs).map((r) => toRecItem(r, playlistId, filtered));
      set({ queue: [...cur.queue, ...items] });
      if (playAfter && !stillAsked()) prepareNext();
      else if (playAfter) {
        const nextIdx = get().index + 1;
        if (nextIdx < get().queue.length) await startAt(nextIdx);
      } else {
        prepareNext(); // liste sonundaydık → artık sıradaki var
      }
    } catch (e) {
      console.warn("[radyo] beslenemedi:", errorText(e));
      if (mine !== epoch) return;
      if (playWhenRefilled !== null) {
        if (!stillAsked()) return;
        set({ loading: false });
        // ⛔ BUG'DI: kuyruk biterken besleme ağ yüzünden başarısız olunca çalma
        // DURUYORDU (Keşfet "sonsuz" olmasına rağmen). Önce hazır (indirilmiş/
        // önbellekteki) bir parçayla sür, yoksa bağlantı gelince yeniden besle.
        const k = await nextReadyOffline(get().queue, get().index);
        if (!stillAsked()) return;
        if (k !== null && k !== get().index) {
          console.log("[radyo] besleme yok — hazır parçayla devam");
          void startAt(k);
        } else {
          const uid = get().current?.uid;
          whenOnline(() => {
            if (wantsPlayback() && get().current?.uid === uid && !get().loading) void refillRadio(true);
          });
        }
      }
    } finally {
      if (refilling === mine) {
        // Kuyruk biterken bekleniyordu ve o arada sıra yeniden kuruldu → karar baştan verilsin.
        const undecided = mine !== epoch && playWhenRefilled !== null && stillAsked();
        refilling = null;
        playWhenRefilled = null;
        if (undecided) void get().next("ended");
      }
    }
  }

  /** Sıradakiler değişti: kuyruk bitip bekliyorduysa yeni ilk şarkıya geç, değilse hazırla. */
  function upcomingReplaced(): void {
    const waiting = playWhenRefilled !== null && stillAsked();
    playWhenRefilled = null;
    const at = get().index + 1;
    if (waiting && at < get().queue.length) {
      void startAt(at);
      return;
    }
    prepareNext();
    void prefetchNext(); // önden inenler de yeni sıraya göre
  }

  function replaceUpcoming(next: QueueItem[], over: Partial<PlayerState>): number {
    set((x) => ({ queue: [...x.queue.slice(0, x.index + 1), ...next], ...over }));
    epoch++;
    upcomingReplaced();
    return epoch;
  }

  /** Öneri getir ve MEVCUT kuyruğa `recEveryN` aralıkla serpiştir (akıllı karışık). */
  async function fetchAndInterleave(playlistId: string, extraExclude: string[] = []): Promise<void> {
    if (!recsAllowed()) return;
    const s = useSettingsStore.getState();
    // Liste profili kendi sıklığını verebilir ("bu listede her 2 şarkıda bir öneri").
    const everyN = getPlaylistPrefs(playlistId).everyN || s.recEveryN;
    const st = get();
    const remaining = Math.max(1, st.queue.length - st.index);
    const started = epoch;
    try {
      const recs = await recommendInPlayer({
        playlistId,
        excludeIds: new Set([...extraExclude, ...st.queue.map((i) => i.id), ...st.skippedRecIds, ...recommendedThisSession]),
        excludeCores: buildExcludeCores(),
        limit: Math.max(2, Math.min(TARGET_QUEUE_AHEAD, Math.ceil(remaining / everyN) + 1)),
        useYouTube: s.recYouTube,
        useLibrary: s.recLibrary,
        halfLifeDays: s.karmaHalfLifeDays,
      });
      if (!recs.length || started !== epoch) return;
      rememberRecs(recs);
      const cur = get();
      if (!cur.radioActive || cur.radioPlaylistId !== playlistId) return;
      const q = [...cur.queue];
      const recItems = spreadByArtist(recs).map((r) => toRecItem(r, playlistId));
      let insertAt = cur.index + everyN + 1;
      let ri = 0;
      while (ri < recItems.length && insertAt <= q.length) {
        q.splice(insertAt, 0, recItems[ri++]);
        insertAt += everyN + 1;
      }
      while (ri < recItems.length) q.push(recItems[ri++]);
      set({ queue: q });
      prepareNext();
    } catch (e) {
      console.warn("[akıllı karışık] öneriler serpiştirilemedi:", errorText(e));
    }
  }

  /** Keşfet mi çalıyor? (öneri radyosunun sanal "Keşfet" listesi) */
  const inDiscovery = (st: PlayerState) => st.radioActive && st.radioPlaylistId === DISCOVERY_ID && st.queue.length > 0;

  /** Verilen anın keşif partisini kenara koy (kuyruk birazdan başka bir şeyle değişecek). */
  function stashDiscovery(st: PlayerState, positionMs: number): void {
    if (!inDiscovery(st) || !st.current) return;
    const saved = saveDiscoverySession({
      queue: st.queue,
      index: st.index,
      positionMs,
      seedArtists: st.discoverySeedArtists,
      filters: st.discoveryFilters,
      lockedSeedArtist: st.lockedSeedArtist,
      savedAt: Date.now(),
    });
    set({ savedDiscovery: saved });
    console.log(`[keşfet] parti kenara kondu: ${st.index + 1}/${st.queue.length} · ${st.current.title}`);
  }

  /**
   * Kuyruk başka bir şeyle değişmeden hemen önce: çalanın dinlenen kısmını kaydet
   * ve Keşfet çalıyorsa partiyi kenara koy.
   *
   * ⚠️ BUG'DI (kullanıcı raporu 2026-09-14): "Keşfet dışında bir listeden şarkı
   * açınca Keşfet gidiyor." Ayrıca listeden şarkı açmak bir ÇIKIŞ olduğu hâlde
   * kaydedilmiyordu — 2 dk dinlenmiş öneri öneri motoruna hiç ulaşmıyordu.
   */
  async function leaveCurrent(): Promise<void> {
    epoch++;
    const st = get();
    if (!st.current) return;
    const { positionMs, durationMs } = await heard();
    recordOutgoing("jump", positionMs, durationMs);
    stashDiscovery(st, positionMs || st.pendingStartMs);
  }

  /** Keşif partisini kuyruk yapıp çalmaya başlar (startDiscovery + reroll ortak). */
  async function startBatch(recs: Recommendation[], filtered: boolean): Promise<void> {
    // ⛔ BUG'DI: yeni parti başlatınca çalan şarkının dinlemesi hiç yazılmıyordu.
    await leaveCurrent();
    rememberRecs(recs);
    const items = spreadByArtist(recs).map((r) => toRecItem(r, DISCOVERY_ID, filtered));
    set({
      // Yeni parti eskisinin yerini alır: "kaldığın keşif" artık bu.
      savedDiscovery: saveDiscoverySession(null),
      queue: items,
      radioActive: true,
      radioPlaylistId: DISCOVERY_ID,
      shuffleMode: "smart",
      discoverySeedArtists: seedArtistsOf(recs),
    });
    await startAt(0);
  }

  /** Bağlantı yokken Keşfet: telefonda hazır duran şarkılardan, aynı zevk sıralamasıyla. */
  async function startOffline(started: number): Promise<void> {
    const recs = await offlineMix(TARGET_QUEUE_AHEAD + 4, useSettingsStore.getState().karmaHalfLifeDays);
    if (started !== epoch) return;
    useToastStore.getState().show(t(recs.length ? "m.discover.offline" : "m.player.noConnection"), "info");
    if (recs.length) await startBatch(recs, false); // filtreye bakılmadan kuruldu
  }

  recordNaturalEnd = (positionMs, durationMs) => recordOutgoing("ended", positionMs, durationMs);
  finishStart = afterStart;

  // ── durum + eylemler ────────────────────────────────────────────────────
  return {
    current: null,
    queue: [],
    index: -1,
    loading: false,
    error: null,
    shuffleMode: "off",
    repeat: "off",
    radioActive: false,
    radioPlaylistId: null,
    skippedRecIds: new Set(),
    discovering: false,
    discoverySeedArtists: [],
    discoveryFilters: [],
    lockedSeedArtist: null,
    pendingStartMs: 0,
    savedDiscovery: null,

    playNow: async (track, queue, playlistId, startMs = 0) => {
      await leaveCurrent();
      const items = (queue ?? [track]).map((t) => toItem(t, playlistId));
      const idx = Math.max(0, items.findIndex((i) => i.id === track.id));
      const smart = get().shuffleMode === "smart" && !!playlistId && playlistId !== DISCOVERY_ID;
      const mode = get().shuffleMode === "smart" && !smart ? "off" : get().shuffleMode;
      preShuffleOrder = null;
      // Karışık açıkken listeden çalma: tıklanan şarkı başta, gerisi bir kez karışık.
      const arranged = mode === "shuffle" ? shuffledAround(items, items[idx]) : { queue: items, index: idx };
      set({
        queue: arranged.queue,
        radioActive: smart,
        radioPlaylistId: smart ? (playlistId ?? null) : null,
        // Listeden normal çalma Keşfet'in karışık kilidini taşımasın.
        shuffleMode: mode,
      });
      await startAt(arranged.index, { startMs });
      if (smart && playlistId) void fetchAndInterleave(playlistId, items.map((i) => i.id));
    },

    resumeDiscovery: async (at) => {
      const saved = get().savedDiscovery ?? loadDiscoverySession();
      if (!saved?.queue.length || inDiscovery(get())) return;
      await leaveCurrent();
      const queue = revive(saved.queue, saved.filters);
      const index = Math.min(Math.max(0, at ?? saved.index), queue.length - 1);
      rememberRecs(queue.filter((i) => i.isRecommendation) as unknown as Recommendation[]);
      discoveryPrewarm = null;
      set({
        savedDiscovery: saveDiscoverySession(null),
        queue,
        radioActive: true,
        radioPlaylistId: DISCOVERY_ID,
        shuffleMode: "smart",
        lockedSeedArtist: saved.lockedSeedArtist,
        discoverySeedArtists: saved.seedArtists,
        discoveryFilters: saved.filters,
      });
      console.log(`[keşfet] kaldığın keşif sürüyor: ${index + 1}/${queue.length}`);
      await startAt(index, { startMs: index === saved.index ? saved.positionMs : 0 });
    },

    playShuffled: async (tracks, playlistId) => {
      if (!tracks.length) return;
      await leaveCurrent();
      const shuffled = [...tracks];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      set({
        queue: shuffled.map((t) => toItem(t, playlistId)),
        // Kuyruk zaten karışık: "shuffle" modu rastgele atlama yapar ve sırayı
        // görünmez kılar → sıra karışık ama doğrusal ilerlesin.
        shuffleMode: "off",
        radioActive: false,
        radioPlaylistId: null,
      });
      await startAt(0);
    },

    startSmartShuffle: async (tracks, playlistId) => {
      if (!tracks.length) return;
      await leaveCurrent();
      const items = weightedShuffle(tracks).map((t) => toItem(t, playlistId));
      set({ queue: items, radioActive: true, radioPlaylistId: playlistId, shuffleMode: "smart" });
      await startAt(0);
      await fetchAndInterleave(playlistId, tracks.map((t) => t.id));
    },

    startDiscovery: async (opts = {}) => {
      if (opts.filters) set({ discoveryFilters: opts.filters });
      if (opts.lockedSeedArtist !== undefined) {
        set({ lockedSeedArtist: opts.lockedSeedArtist ? opts.lockedSeedArtist.toLowerCase() : null });
      }
      if (opts.filters || opts.lockedSeedArtist !== undefined) discoveryPrewarm = null;
      const cur = get();
      // Keşfet zaten çalıyorsa sayfaya her girişte kuyruk SIFIRLANMAZ.
      if (!opts.force && cur.radioActive && cur.radioPlaylistId === DISCOVERY_ID && cur.queue.length) return;
      if (cur.discovering) return; // arka arkaya basışları yut
      if (!recsAllowed()) {
        useToastStore.getState().show(t("common.recsOff"), "info");
        return;
      }
      set({ discovering: true, error: null });
      const started = epoch;
      try {
        // Ağ yokken hazır parti de çalınamaz (inmemiş olabilir).
        if (useConnection.getState().offline) {
          await startOffline(started);
          return;
        }
        const filtered = get().discoveryFilters.length > 0;
        let recs = discoveryPrewarm;
        discoveryPrewarm = null;
        recs ??= await fetchDiscovery({
          excludeSeedArtists: opts.force ? new Set(cur.discoverySeedArtists.map((a) => a.toLowerCase())) : new Set(),
          record: false, // ancak gerçekten kullanılınca yazılır
        });
        if (started !== epoch) return;
        if (!recs.length) {
          useToastStore.getState().show(t("home.noData"), "info");
          return;
        }
        void recordRecommended(recs);
        await startBatch(recs, filtered);
      } catch (e) {
        console.error("[keşfet] başlatılamadı:", e);
        if (e instanceof SourcesUnreachable) await startOffline(started);
        else set({ error: errorText(e) });
      } finally {
        set({ discovering: false });
      }
    },

    // "Başka tarz": çalan şarkı sürer, SIRADAKİLER şu anki partinin tohum sanatçıları
    // dışından yeniden kurulur. Eski sıra tek dokunuşla geri gelir.
    rerollDiscovery: async () => {
      if (get().discovering) return;
      if (!inDiscovery(get())) return get().startDiscovery({ force: true });
      const toast = useToastStore.getState().show;
      if (useConnection.getState().offline) {
        toast(t("m.player.noConnection"), "info");
        return;
      }
      set({ discovering: true });
      const started = epoch;
      try {
        const st = get();
        const left = [...st.discoverySeedArtists, st.current?.seedArtist ?? ""].filter(Boolean);
        const recs = await fetchDiscovery({
          excludeSeedArtists: new Set(left.map((a) => a.toLowerCase())),
          lockedSeedArtist: null, // kilit eski tarzı geri getirirdi
          record: false,
        });
        if (started !== epoch) return;
        if (!recs.length) {
          toast(t("queue.noOtherStyle"), "info");
          return;
        }
        void recordRecommended(recs);
        rememberRecs(recs);
        const before = get();
        const ahead = before.queue.slice(before.index + 1);
        const styles = seedArtistsOf(recs);
        const mine = replaceUpcoming(
          [...ahead.filter((i) => i.userQueued), ...spreadByArtist(recs).map((r) => toRecItem(r, DISCOVERY_ID, st.discoveryFilters.length > 0))],
          { discoverySeedArtists: styles, lockedSeedArtist: null }
        );
        toast(
          styles.length ? t("queue.newStyle", { artists: styles.slice(0, 3).join(", ") }) : t("queue.newBatch"),
          "info",
          {
            label: t("player.undo"),
            fn: () => {
              if (mine !== epoch) return; // bu arada kuyruk yeniden kuruldu
              // Elle eklenenler GÜNCEL kuyruktan: çalınan ikinci kez girmez, silinen geri gelmez.
              const own = get().queue.slice(get().index + 1).filter((i) => i.userQueued);
              const added = own.filter((i) => !ahead.some((o) => o.uid === i.uid));
              const old = ahead.filter((o) => !o.userQueued || own.some((i) => i.uid === o.uid));
              replaceUpcoming([...added, ...old], {
                discoverySeedArtists: before.discoverySeedArtists,
                lockedSeedArtist: before.lockedSeedArtist,
              });
            },
          }
        );
      } catch (e) {
        console.error("[keşfet] başka tarz başarısız:", e);
        if (e instanceof SourcesUnreachable) toast(t("m.player.noConnection"), "info");
      } finally {
        set({ discovering: false });
      }
    },

    moreLikeThis: async (item) => {
      const artist = item.seedArtist || item.artist;
      if (!artist || get().discovering) return;
      // Liste çalıyorsa öneriler LİSTENİN tarzında kalır (masaüstüyle aynı).
      const listId = [get().radioPlaylistId, item.playlistId].find(isRealPlaylist);
      const playlistId = listId ?? DISCOVERY_ID;
      set({ discovering: true });
      try {
        await setArtistPref(artist, PREF_MORE);
        if (!listId) set({ lockedSeedArtist: artist.toLowerCase() });
        const st = get();
        const started = epoch;
        const keep = st.queue.slice(0, st.index + 1);
        const s = useSettingsStore.getState();
        const recs = await recommendInPlayer({
          playlistId,
          filters: listId ? undefined : st.discoveryFilters,
          lockedSeedArtist: listId ? undefined : artist,
          seedTrack: { sourceId: item.sourceId, artist: item.artist },
          excludeIds: new Set([...st.skippedRecIds, ...recommendedThisSession, ...keep.map((k) => k.id)]),
          excludeCores: buildExcludeCores(),
          limit: TARGET_QUEUE_AHEAD,
          useYouTube: s.recYouTube,
          useLibrary: s.recLibrary,
          halfLifeDays: s.karmaHalfLifeDays,
        });
        if (started !== epoch) return;
        if (!recs.length) {
          useToastStore.getState().show(t("discover.moreLikeEmpty"), "info");
          return;
        }
        rememberRecs(recs);
        // Öneriler gelirken kuyruk ilerlemiş ya da değişmiş olabilir → güncel hâline ekle.
        const now = get();
        const mine = now.queue.slice(now.index + 1).filter((i) => i.userQueued);
        const filtered = !listId && st.discoveryFilters.length > 0;
        replaceUpcoming([...mine, ...spreadByArtist(recs).map((r) => toRecItem(r, playlistId, filtered))], {
          radioActive: true,
          radioPlaylistId: playlistId,
          ...(listId ? {} : { discoverySeedArtists: [artist] }),
        });
        useToastStore.getState().show(t("discover.moreLikeDone", { artist }), "success");
      } catch (e) {
        console.error("[keşfet] tarz yönlendirme başarısız:", e);
        if (e instanceof SourcesUnreachable) useToastStore.getState().show(t("m.player.noConnection"), "info");
      } finally {
        set({ discovering: false });
      }
    },

    setDiscoveryFilters: (ids) => {
      set({ discoveryFilters: ids });
      discoveryPrewarm = null;
    },

    setLockedSeedArtist: (artist) => {
      set({ lockedSeedArtist: artist ? artist.toLowerCase() : null });
      discoveryPrewarm = null;
    },

    toggle: async () => {
      const st = get();
      const item = st.current ?? st.queue[st.index] ?? st.queue[0];
      if (!item) return;
      // ⚠️ Nesne kimliğiyle (indexOf) değil uid ile ara: kaynak yeniden
      // bağlanınca kuyruk öğeleri kopyalanıyor ve referans eşleşmiyordu.
      const at = Math.max(0, st.queue.findIndex((i) => i.uid === item.uid));
      if (st.loading) {
        // Takıldıysa (4 sn+) aynı parçayı yeniden dene — oynat tuşu ölmesin.
        if (Date.now() - loadingSince < 4000) return;
        useToastStore.getState().show(t("player.retrying"), "info");
        await startAt(at, { startMs: st.pendingStartMs });
        return;
      }
      leftUid = null;
      // Açılışta geri yüklenen kuyruk henüz motora yüklenmedi → kaldığı yerden yükle.
      if (engine.loadedItemUid() !== item.uid) {
        await startAt(at, { startMs: st.pendingStartMs });
        return;
      }
      const state = (await TrackPlayer.getPlaybackState()).state;
      if (state === State.Playing || state === State.Buffering || state === State.Loading) {
        setWantPlaying(false);
        await TrackPlayer.pause(); // ses geçişi yerelde (MusicService.pause)
      } else {
        // Oynatıcı hata/son durumundaysa play() sessizce hiçbir şey yapmaz.
        if (state === State.Error || state === State.Ended || state === State.None) {
          const { position } = await TrackPlayer.getProgress();
          await startAt(st.index, { startMs: state === State.Ended ? 0 : Math.round(position * 1000) });
          return;
        }
        setWantPlaying(true);
        await TrackPlayer.play();
      }
    },

    next: async (reason = "next") => {
      const st = get();
      if (!st.queue.length || !st.current) return;
      const { positionMs, durationMs } = await heard();
      if (positionMs > 0 || reason === "error") recordOutgoing(reason, positionMs, durationMs);

      // Tekrar-tek YALNIZ doğal bitişte döner; "sonraki"ye basan gerçekten ilerlemek
      // istiyor (masaüstünde tuş da aynı şarkıyı başa sarıyordu).
      if (st.repeat === "one" && reason === "ended") {
        if (engine.loadedItemUid() === st.current.uid) {
          await TrackPlayer.seekTo(0);
          await TrackPlayer.play();
        } else await startAt(st.index);
        return;
      }

      const plan = planNext();
      if (plan === "refill") {
        leftUid = st.current.uid;
        await refillRadio(true);
        return;
      }
      if (plan === "stop") {
        setWantPlaying(false);
        await TrackPlayer.pause().catch(() => {});
        await TrackPlayer.seekTo(0).catch(() => {});
        set({ loading: false });
        return;
      }
      const target = get().queue[plan.index];
      const prepared = engine.preparedNext();
      if (prepared && prepared.uid === target?.uid) {
        set({ index: plan.index, current: target, error: null, pendingStartMs: 0 });
        if (await engine.skipToPrepared()) return; // olay işleyici afterStart'ı çağırır
      }
      await startAt(plan.index);
    },

    previous: async () => {
      const st = get();
      if (!st.queue.length) return;
      const { positionMs, durationMs } = await heard();
      // 3 saniyeden sonra "önceki" = baştan başlat (yaygın oynatıcı davranışı).
      if (positionMs > 3000 || st.index <= 0) {
        if (engine.loadedItemUid() === st.current?.uid) await TrackPlayer.seekTo(0);
        else set({ pendingStartMs: 0 });
        return;
      }
      lastPrevAt = Date.now();
      recordOutgoing("prev", positionMs, durationMs);
      await startAt(st.index - 1);
    },

    jumpTo: async (index) => {
      const st = get();
      if (index < 0 || index >= st.queue.length || index === st.index) return;
      const { positionMs, durationMs } = await heard();
      recordOutgoing("jump", positionMs, durationMs);
      await startAt(index);
    },

    removeFromQueue: (uid) => {
      const { queue, index, current } = get();
      if (current?.uid === uid) return;
      const at = queue.findIndex((i) => i.uid === uid);
      if (at < 0) return;
      set({ queue: queue.filter((i) => i.uid !== uid), index: at < index ? index - 1 : index });
      prepareNext();
    },

    moveInQueue: (from, to) => {
      const { queue, current, index } = get();
      if (from === to || from < 0 || to < 0 || from >= queue.length || to >= queue.length) return;
      const nq = [...queue];
      const [moved] = nq.splice(from, 1);
      nq.splice(to, 0, moved);
      const found = current ? nq.findIndex((i) => i.uid === current.uid) : -1;
      set({ queue: nq, index: found >= 0 ? found : index });
      prepareNext();
    },

    clearUpcoming: () => {
      const { queue, index } = get();
      set({ queue: queue.slice(0, index + 1) });
      prepareNext();
    },

    reshuffleUpcoming: () => {
      const { queue, index } = get();
      set({ queue: [...queue.slice(0, index + 1), ...shuffleArray(queue.slice(index + 1))] });
      prepareNext();
    },

    enqueue: (track, where) => {
      const st = get();
      // Listeye ait sayılmaz (masaüstüyle aynı): elle seçilen şarkı liste dinlemesi değildir.
      const item: QueueItem = { ...toItem(track), userQueued: true };
      if (!st.current) {
        set({ queue: [item] });
        void startAt(0);
        return;
      }
      const q = [...st.queue];
      q.splice(where === "next" ? st.index + 1 : q.length, 0, item);
      set({ queue: q });
      prepareNext();
      useToastStore.getState().show(where === "next" ? t("m.queue.addedNext") : t("m.queue.addedEnd"), "success");
    },

    cycleShuffle: () => {
      const { shuffleMode, radioActive, radioPlaylistId } = get();
      if (radioActive && radioPlaylistId === DISCOVERY_ID) {
        useToastStore.getState().show(t("player.discoveryShuffleLocked"), "info");
        return;
      }
      if (shuffleMode === "off") {
        const { queue, current } = get();
        set({ shuffleMode: "shuffle", ...shuffledAround(queue, current) });
      } else if (shuffleMode === "shuffle") {
        const playlistId = get().current?.playlistId;
        set({ shuffleMode: "smart" });
        if (playlistId) {
          set({ radioActive: true, radioPlaylistId: playlistId });
          void fetchAndInterleave(playlistId);
        } else {
          useToastStore.getState().show(t("player.smartShuffleNeedsList"), "info");
        }
      } else {
        // Akıllı karışıktan çık: sıradaki önerileri at, çalan kalsın; karışık
        // öncesi sıra biliniyorsa ona dön (masaüstü v1.9.7 `preShuffleOrder`).
        const { queue, index, current } = get();
        const filtered = restoreOrder(queue.filter((item, i) => !(i > index && item.isRecommendation)), current);
        epoch++;
        const newIndex = current ? filtered.findIndex((i) => i.uid === current.uid) : index;
        set({
          queue: filtered,
          index: newIndex >= 0 ? newIndex : index,
          radioActive: false,
          radioPlaylistId: null,
          shuffleMode: "off",
        });
      }
      prepareNext();
    },

    cycleRepeat: () => {
      const order: RepeatMode[] = ["off", "all", "one"];
      set({ repeat: order[(order.indexOf(get().repeat) + 1) % order.length] });
      prepareNext();
    },

    adoptRemoteQueue: async (remote) => {
      if (!remote.queue.length) return;
      // Kuyruk duraklatılmış kurulur: çalma isteği sürseydi bekçi ya da kurtarma başlatırdı.
      setWantPlaying(false);
      // ⛔ BUG'DI: başka cihazdan devralınca telefonda çalan şarkının dinlemesi hiç yazılmıyordu.
      const left = leaveCurrent();
      const mine = epoch;
      await left;
      if (mine !== epoch) return; // o arada başka şey seçildi
      const index = Math.min(Math.max(0, remote.queueIndex), remote.queue.length - 1);
      engine.markUnloaded();
      void TrackPlayer.reset().catch(() => {});
      const queue = revive(remote.queue, remote.filters);
      const discovery = remote.mode === "discovery";
      if (discovery) rememberRecs(queue.filter((i) => i.isRecommendation) as unknown as Recommendation[]);
      set({
        queue,
        index,
        current: queue[index],
        loading: false,
        error: null,
        pendingStartMs: remote.positionMs,
        radioActive: discovery,
        radioPlaylistId: discovery ? DISCOVERY_ID : null,
        shuffleMode: discovery ? "smart" : "off",
        discoverySeedArtists: remote.seeds,
        discoveryFilters: remote.filters,
      });
      // Oynat'a basınca beklemesin: adresi şimdiden çöz (indirme değil).
      void prewarmUrls(queue.slice(index, index + 2).map((i) => i.sourceId));
    },

    refreshUpcoming: () => prepareNext(),

    reconnect: async (positionMs) => {
      const { current, index } = get();
      if (!current) return;
      invalidateUrl(current.sourceId);
      await startAt(index, { startMs: positionMs });
    },

    restylePlaylist: (playlistId) => {
      const { radioActive, radioPlaylistId, queue, index, current } = get();
      if (!radioActive || radioPlaylistId !== playlistId) return false;
      const kept = queue.filter((item, i) => !(i > index && item.isRecommendation));
      const at = current ? kept.findIndex((i) => i.uid === current.uid) : index;
      epoch++;
      set({ queue: kept, index: at >= 0 ? at : index });
      prepareNext();
      void fetchAndInterleave(playlistId, kept.map((i) => i.id));
      return true;
    },

    restore: () => {
      set({ savedDiscovery: loadDiscoverySession() });
      const raw = useSettingsStore.getState().resumeState;
      if (get().current) {
        console.log("[devam] kuyruk zaten dolu — geri yükleme atlandı");
        return;
      }
      if (!raw) {
        console.log("[devam] kayıtlı durum yok");
        return;
      }
      try {
        const saved = JSON.parse(raw) as {
          mode?: "discovery" | "queue";
          queue?: QueueItem[];
          queueIndex?: number;
          track?: Track;
          positionMs?: number;
          savedAt?: number;
          /** `null`: bu telefonda hiç çalmadı (devralınmış). Alan yoksa eski sürümün kaydıdır. */
          heardAt?: number | null;
          seedArtists?: string[];
          filters?: string[];
          lockedSeedArtist?: string | null;
          radioActive?: boolean;
          radioPlaylistId?: string | null;
          shuffleMode?: ShuffleMode;
          repeat?: RepeatMode;
        };
        // Gövdeden sonra yazılan daha yeni konum (yalnız konum değiştiyse gövde yazılmıyor).
        const savedCurrentId = saved.queue?.[saved.queueIndex ?? 0]?.id ?? saved.track?.id;
        const newer = newerResumePosition(savedCurrentId, saved.savedAt ?? 0);
        if (newer) Object.assign(saved, { positionMs: newer.positionMs, savedAt: newer.savedAt, heardAt: newer.heardAt });
        const heardBefore = saved.heardAt === undefined ? saved.savedAt : saved.heardAt;
        const age = saved.savedAt ? `${Math.round((Date.now() - saved.savedAt) / 60_000)} dk önce` : "zamanı bilinmiyor";
        if (saved.mode === "discovery") {
          if (!saved.queue?.length) return;
          const queue = revive(saved.queue, saved.filters);
          const index = Math.min(Math.max(0, saved.queueIndex ?? 0), queue.length - 1);
          rememberRecs(queue.filter((i) => i.isRecommendation) as unknown as Recommendation[]);
          set({
            queue,
            index,
            current: queue[index],
            pendingStartMs: saved.positionMs ?? 0,
            radioActive: true,
            radioPlaylistId: DISCOVERY_ID,
            shuffleMode: "smart",
            repeat: saved.repeat ?? "off",
            lockedSeedArtist: saved.lockedSeedArtist ?? null,
            discoverySeedArtists: saved.seedArtists ?? [],
            discoveryFilters: saved.filters ?? [],
          });
          if (heardBefore) noteHeard(queue[index].uid, heardBefore);
          console.log(`[devam] Keşfet geri yüklendi: ${index + 1}/${queue.length} (${age})`);
          return;
        }
        const list = saved.queue?.length ? saved.queue : saved.track ? [{ ...saved.track, uid: "" }] : [];
        if (!list.length) return;
        const queue = revive(list);
        const index = Math.min(Math.max(0, saved.queueIndex ?? 0), queue.length - 1);
        const radio = !!saved.radioActive && !!saved.radioPlaylistId;
        set({
          queue,
          index,
          current: queue[index],
          pendingStartMs: saved.positionMs ?? 0,
          radioActive: radio,
          radioPlaylistId: radio ? (saved.radioPlaylistId ?? null) : null,
          shuffleMode: saved.shuffleMode ?? "off",
          repeat: saved.repeat ?? "off",
        });
        if (heardBefore) noteHeard(queue[index].uid, heardBefore);
        console.log(`[devam] kuyruk geri yüklendi: ${index + 1}/${queue.length}${radio ? " (akıllı karışık)" : ""} (${age})`);
      } catch (e) {
        console.warn("[devam] kayıtlı durum okunamadı:", e);
      }
    },
  };
});

// ── Track-player olaylarından çağrılanlar (audio/autoAdvance.ts) ────────────

/**
 * Track-player hazırlanan sıradaki öğeye geçti. Doğal bitişse sinyal kaydedilir;
 * kullanıcı "sonraki"ye bastıysa kayıt zaten `next()`'te yazıldı.
 */
export async function onAdvancedTo(uid: string, natural: { positionMs: number; durationMs: number } | null): Promise<void> {
  const st = usePlayerStore.getState();
  const idx = st.queue.findIndex((i) => i.uid === uid);
  if (idx < 0) return;
  if (natural) {
    // Öncekini "sonuna kadar dinlendi" diye yaz; sonra yeni öğeye geç.
    recordNaturalEnd(natural.positionMs, natural.durationMs);
    usePlayerStore.setState({ index: idx, current: st.queue[idx], error: null, pendingStartMs: 0 });
  }
  await engine.adoptActive(uid);
  // Beklerken kullanıcı başka parçaya geçmiş ya da kuyruk değişmiş olabilir.
  if (usePlayerStore.getState().current?.uid !== uid) return;
  usePlayerStore.setState({ loading: false });
  finishStart();
}


// Yer tutucu parçanın meta verisi geldi → kuyruk, mini oynatıcı ve bildirim adı görsün.
onMetaFilled((trackId, meta) => {
  const patch = (i: QueueItem): QueueItem =>
    i.id === trackId && !i.title
      ? { ...i, title: meta.title, artist: meta.artist, thumbnail: meta.thumbnail ?? i.thumbnail, durationMs: meta.durationMs || i.durationMs }
      : i;
  usePlayerStore.setState((s) => ({ queue: s.queue.map(patch), current: s.current ? patch(s.current) : null }));
});

// Silinen video başka yüklemeye bağlandı → kuyruktaki kopyalar da güncellensin.
onRelinked((trackId, sourceId) => {
  usePlayerStore.setState((s) => ({
    queue: s.queue.map((i) => (i.id === trackId ? { ...i, sourceId } : i)),
    current: s.current?.id === trackId ? { ...s.current, sourceId } : s.current,
  }));
});

// "Şarkı bitince dur" açılınca, zaten hazırlanmış sıradaki track-player
// kuyruğundan çıkarılmalı — yoksa ExoPlayer kendisi geçer ve uyku işlemez.
useSleepTimer.subscribe((s, prev) => {
  if (s.afterTrack !== prev.afterTrack) usePlayerStore.getState().refreshUpcoming();
});
useSettingsStore.subscribe((s, prev) => {
  if (s.queueEndBehavior !== prev.queueEndBehavior || s.recEnabled !== prev.recEnabled) {
    usePlayerStore.getState().refreshUpcoming();
  }
  if (s.normalizeVolume !== prev.normalizeVolume) {
    const { current, refreshUpcoming } = usePlayerStore.getState();
    if (current) void engine.refreshGain(current).then(refreshUpcoming);
  }
});

// Akıştan hazırlanan sıradaki önden indirildi → dosyadan hazırla (ikinci kez inmesin).
useDownloadStore.subscribe((s, prev) => {
  if (s.jobs === prev.jobs) return;
  const { queue, index, refreshUpcoming } = usePlayerStore.getState();
  const next = queue[index + 1];
  if (!next || s.jobs[next.id]?.status !== "done" || prev.jobs[next.id]?.status === "done") return;
  void engine
    .dropStreamedNext(next.uid)
    .then((dropped) => dropped && refreshUpcoming())
    .catch((e) => console.warn("[prefetch] dosyaya geçilemedi:", errorText(e)));
});

/** Kuyruk ilerlemeden biten parçanın dinlemesini yaz ("şarkı bitince dur"). */
export function recordEndedPlay(positionMs: number, durationMs: number): void {
  recordNaturalEnd(positionMs, durationMs);
}

// ── saf yardımcılar ───────────────────────────────────────────────────────

function recsAllowed(): boolean {
  const s = useSettingsStore.getState();
  return s.recEnabled && (s.recYouTube || s.recLibrary);
}

function seedArtistsOf(recs: Recommendation[]): string[] {
  return Array.from(new Set(recs.map((r) => r.seedArtist).filter((a): a is string => !!a)));
}

function rememberRecs(recs: Pick<Recommendation, "id" | "title" | "artist">[]): void {
  for (const r of recs) {
    recommendedThisSession.add(r.id);
    recommendedCoresThisSession.add(songCore(r.title, r.artist));
  }
}

/** Bu oturumda önerilenler + kuyrukta olanların şarkı çekirdekleri. */
function buildExcludeCores(): Set<string> {
  const cores = new Set(recommendedCoresThisSession);
  for (const it of usePlayerStore.getState().queue) cores.add(songCore(it.title, it.artist));
  return cores;
}

async function fetchDiscovery(opts: {
  excludeSeedArtists: Set<string>;
  record?: boolean;
  /** Verilmezse kilitli tarz sürer. */
  lockedSeedArtist?: null;
}): Promise<Recommendation[]> {
  const s = useSettingsStore.getState();
  const st = usePlayerStore.getState();
  return recommendInPlayer({
    playlistId: DISCOVERY_ID,
    filters: st.discoveryFilters,
    lockedSeedArtist: opts.lockedSeedArtist === null ? undefined : (st.lockedSeedArtist ?? undefined),
    excludeSeedArtists: opts.excludeSeedArtists,
    excludeIds: new Set([...st.skippedRecIds, ...recommendedThisSession]),
    excludeCores: buildExcludeCores(),
    limit: TARGET_QUEUE_AHEAD + 4,
    useYouTube: s.recYouTube,
    useLibrary: s.recLibrary,
    halfLifeDays: s.karmaHalfLifeDays,
    record: opts.record,
  });
}

/**
 * Keşfet'i önden hazırla (kayıt YAPILMAZ — kullanılmadan "harcanmasın";
 * kullanılınca `recordRecommended` ile yazılır). Yalnız Wi-Fi'da çağrılır.
 */
export async function prewarmDiscovery(): Promise<void> {
  if (prewarming || discoveryPrewarm || !recsAllowed()) return;
  prewarming = true;
  try {
    const { discoveryFilters: filters, lockedSeedArtist: locked } = usePlayerStore.getState();
    const recs = await fetchDiscovery({ excludeSeedArtists: new Set(), record: false });
    // ⛔ BUG'DI: hazırlanırken filtre ya da tarz değişince eski türdeki parti saklanıp çalınıyordu.
    const now = usePlayerStore.getState();
    if (now.discoveryFilters !== filters || now.lockedSeedArtist !== locked) return;
    if (recs.length) {
      discoveryPrewarm = recs;
      void prewarmUrls(recs.slice(0, 2).map((r) => r.sourceId));
    }
  } catch (e) {
    console.warn("[keşfet] önden hazırlık başarısız:", errorText(e));
  } finally {
    prewarming = false;
  }
}

/** Bağlantısız kalınca müziğin sürmesi için önden hazır tutulan şarkı sayısı (~15 dakika). */
const PREFETCH_AHEAD = 4;
/** Hızlı hızlı geçerken boşa indirme: ötekiler çalan şarkı bu kadar dinlenince iner. */
const PREFETCH_SETTLE_MS = 15_000;
let aheadTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * ⭐ SIRADAKİLERİ ÖNDEN İNDİR — yalnız Wi-Fi'da (indirme sırası denetler).
 * Kullanıcının istemediği veri mobil bağlantıda ASLA harcanmaz; dosyalar `permanent:false`
 * ile budamaya açık kalır. Sıradaki hemen, sonraki üçü çalan şarkıda durulunca iner.
 */
async function prefetchNext(): Promise<void> {
  if (aheadTimer) clearTimeout(aheadTimer);
  aheadTimer = null;
  const { queue, index } = usePlayerStore.getState();
  const next = queue[index + 1];
  // Kazancı önden ölç: geçişte seviye sıçramasın (yalnız meta veri).
  if (next && next.source !== "local") void premeasure(next.id, next.sourceId);
  if (!useSettingsStore.getState().prefetchEnabled) return;
  if (!getMobileSettings().dataSaver) {
    aheadTimer = setTimeout(() => void prefetchAhead(PREFETCH_AHEAD), PREFETCH_SETTLE_MS);
  }
  await prefetchAhead(1);
}

async function prefetchAhead(count: number): Promise<void> {
  try {
    const { queue, index } = usePlayerStore.getState();
    const due: QueueItem[] = [];
    for (const item of queue.slice(index + 1, index + 1 + count)) {
      if (item.source !== "local" && !(await cachedPath(item.id))) due.push(item);
    }
    useDownloadStore.getState().prefetch(due);
  } catch (e) {
    console.warn("[prefetch] sıradakiler hazırlanamadı:", errorText(e));
  }
}
