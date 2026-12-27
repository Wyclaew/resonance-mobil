import TrackPlayer, {
  AppKilledPlaybackBehavior,
  Capability,
  RatingType,
  RepeatMode,
  type Track as RntpTrack,
} from "react-native-track-player";

import * as Extractor from "../../modules/resonance-extractor";
import { cachedPath, currentSourceId } from "../lib/downloads";
import { isPlayableHere } from "../lib/localAudio";
import { isNetworkError } from "../lib/netError";
import { getMobileSettings, onCellular } from "../lib/mobileSettings";
import { announceRelink, findAlternative, findStandIn, isUnavailable } from "../lib/relink";
import { fillIfPlaceholder } from "../lib/repairTracks";
import { bestThumb } from "../lib/thumbs";
import { useSettingsStore } from "../store/useSettingsStore";
import { getPalette } from "../theme";
import type { QueueItem, Track } from "../types";

// Yerel `Capability` enum sıra numaraları (kotlinaudio/models/Capability.kt).
const NOTIFICATION_LIKE = 12 as Capability;
const NOTIFICATION_DISLIKE = 13 as Capability;
const NOTIFICATION_DOWNLOAD = 14 as Capability;
import { startGain } from "./gain";
import { pauseCount, setWantPlaying } from "./intent";
import { resolveCached } from "./urlCache";

/**
 * SES MOTORU — masaüstündeki Rust `audio.rs` + `scheduleLoad`'ın karşılığı.
 * Kuyruk MANTIĞI `usePlayerStore`'da; burası yalnız "bu öğeyi çal / sıradakini
 * hazırla" der.
 *
 * ⭐ BOŞLUKSUZ GEÇİŞ: track-player'ın kuyruğunda hep [çalan, sıradaki] durur.
 * Sıradakinin adresi önden çözülüp eklendiği için şarkı bitince ExoPlayer
 * kendisi geçer — JS'in adres çözmesini (~2.6 sn) beklemez, ekran kapalıyken
 * de kesinti olmaz. Eskiden kuyrukta tek parça vardı: her geçişte 2-3 sn
 * sessizlik ve bildirimdeki "sonraki" tuşu hiçbir şey yapmıyordu.
 *
 * Track-player kimliği = kuyruk öğesinin `uid`'si (aynı şarkı kuyrukta iki kez
 * olabilir; parça kimliği ayırt etmez).
 */

let ready = false;
let loadToken = 0;
/** Track-player'da şu an yüklü kuyruk öğesi. null = hiçbir şey yüklenmedi. */
let loadedUid: string | null = null;
/** Track-player kuyruğuna eklenmiş sıradaki öğe. */
let prepared: { uid: string; index: number; local?: boolean } | null = null;

export const loadedItemUid = () => loadedUid;
export const preparedNext = () => prepared;

/** En son `prepareUpcoming` isteği. Geç çözülen eski sıradaki, yenisini EZMESİN. */
let prepareToken = 0;

/**
 * Track-player kuyruğunu değiştiren bölümler SIRAYLA çalışır. Her biri birkaç köprü
 * çağrısından oluşuyor; araya giren ikinci bir bölüm sıra numaralarını kaydırıyordu.
 * ⚠️ Yavaş işler (adres çözümü) bölümün DIŞINDA kalmalı.
 */
let queueLock: Promise<unknown> = Promise.resolve();
function withQueue<T>(section: () => Promise<T>): Promise<T> {
  const run = queueLock.then(section, section);
  queueLock = run.catch(() => {});
  return run;
}

/** Önden hazırlanan sıradakini at (yüklenirken hata verdi) — sonra taze adresle yeniden hazırlanır. */
export async function dropPrepared(): Promise<void> {
  ++prepareToken;
  await withQueue(async () => {
    prepared = null;
    await TrackPlayer.removeUpcomingTracks().catch(() => {});
  });
}

/** Uygulama açılışında bir kez. Çift kurulum RNTP'de hata fırlatır. */
export async function setupAudio(): Promise<void> {
  if (ready) return;
  try {
    await TrackPlayer.setupPlayer({
      autoHandleInterruptions: true,
      // ⛔ BUG'DI (kullanıcı: "müzik bazen kendi kendine duruyor"): uyanık kilidi
      // YOKTU (track-player varsayılanı 0). Ekran kapanınca CPU/Wi-Fi uykuya geçip
      // akış tamponu boşalınca çalma duruyordu — Xiaomi'de özellikle sert.
      // 2 = WAKE_MODE_NETWORK (CPU + Wi-Fi kilidi, yalnız çalarken tutulur).
      // ⚠️ Kütüphane bu değeri `getInt` ile okuyup hep 0 alıyordu → patches/.
      androidWakeMode: 2,
      // Ağ hıçkırıklarına dayanıklılık: 2 dk'ya kadar önden tampon (~2.4 MB Opus).
      minBuffer: 30,
      maxBuffer: 120,
      // Spotify'ın oynatıcısı 1.5 sn tamponla başlıyor (APK incelemesi, 2026-11):
      // ilk sesin gelmesi ~1 sn erken; takılma riski minBuffer (30 sn) ile zaten düşük.
      playBuffer: 1.5,
    } as Parameters<typeof TrackPlayer.setupPlayer>[0]);
  } catch (e) {
    // "player already initialized" — sıcak yeniden yüklemede normal.
    console.warn("[audio] setupPlayer:", e);
  }
  await TrackPlayer.updateOptions({
    android: {
      // ⭐ Uygulama son uygulamalardan kaydırılınca (ya da Xiaomi'nin "temizle"
      // düğmesi bunu yapınca) çalma SÜRSÜN — kullanıcı: "ben durdurmadan
      // durmasın". Eskiden `StopPlaybackAndRemoveNotification` idi: müzik
      // "kendi kendine" duruyordu. Durdurmak için bildirimdeki duraklat yeter;
      // duraklatılmışken bildirim kaydırılınca servis kapanır.
      appKilledPlaybackBehavior: AppKilledPlaybackBehavior.ContinuePlayback,
    },
    // ⭐ Bildirimden OY: karma bu uygulamanın çekirdeği, kilit ekranından
    // ulaşılabilir olması gerekir. Başparmak yukarı/aşağı → `vote.ts`.
    ratingType: RatingType.ThumbsUpDown,
    likeOptions: { isActive: false, title: "+1" },
    dislikeOptions: { isActive: false, title: "−1" },
    capabilities: [
      Capability.Play,
      Capability.Pause,
      Capability.SkipToNext,
      Capability.SkipToPrevious,
      Capability.SeekTo,
      Capability.Stop,
      Capability.SetRating,
    ],
    // ⭐ Kilit ekranında 👍 👎 ⬇ (kullanıcı isteği 2026-11). track-player'ın JS
    // tarafında bu yetenekler yok; yerel sıra numaraları `patches/` ile eklenen
    // media3 özel düğmelerine karşılık gelir. Android 13+ medya kontrolünde
    // önceki/sonraki yanında en çok İKİ özel düğme görünür → sıra önemli.
    notificationCapabilities: [
      Capability.Play,
      Capability.Pause,
      Capability.SkipToNext,
      Capability.SkipToPrevious,
      Capability.SeekTo,
      NOTIFICATION_LIKE,
      NOTIFICATION_DISLIKE,
      NOTIFICATION_DOWNLOAD,
    ],
    color: parseInt(getPalette().accent.slice(1), 16),
    progressUpdateEventInterval: 1,
  });
  await TrackPlayer.setRepeatMode(RepeatMode.Off);
  ready = true;
}

/** Akış kalitesi: ayar; mobil veride "veri tasarrufu" açıksa en düşük kademe. */
function quality(): Extractor.StreamQuality {
  if (onCellular() && getMobileSettings().dataSaver) return "low";
  return useSettingsStore.getState().audioQuality;
}

/**
 * Bir parçanın çalınabilir kaynağı: önce YEREL dosya (offline + veri tasarrufu),
 * yoksa (önbellekli) çözülmüş akış adresi.
 */
export async function sourceFor(track: Track): Promise<{ url: string; local: boolean }> {
  // Telefondaki dosya: çıkarım yok, ağ yok.
  if (isPlayableHere(track)) return { url: track.sourceId, local: true };

  // Masaüstündeki yerel dosya (yolu bu cihazda yok): YouTube'daki eşdeğerini
  // çal ama KALICI BAĞLAMA — `source_id`'yi değiştirmek masaüstündeki
  // parçayı bozar (orada dosya duruyor).
  if (track.source === "local") {
    const standIn = await findStandIn(track);
    if (!standIn) throw new Error("bu parça başka cihazdaki bir dosya — YouTube'da eşdeğeri bulunamadı");
    const info = await resolveCached(standIn);
    const stream = Extractor.pickStream(info.streams, quality());
    if (!stream) throw new Error("çalınabilir ses akışı yok");
    return { url: stream.url, local: false };
  }

  const local = await cachedPath(track.id, true);
  if (local) return { url: local, local: true };

  let info;
  try {
    info = await resolveCached(track.sourceId);
    // Senkronun açtığı başlıksız yer tutucu çalınıyorsa, çözümden gelen meta
    // veriyi hemen yaz — onarım turunu beklemeden listede adı/kapağı görünsün.
    if (!track.title) void fillIfPlaceholder(track.id, info).catch(() => {});
  } catch (e) {
    // Video silinmiş/engellenmişse parçayı ÖLDÜRME: aynı şarkının başka
    // yüklemesini bul ve kalıcı olarak ona bağlan (lib/relink.ts).
    if (!isUnavailable(e)) throw e;
    // Kuyruktaki kopya eski olabilir: başka cihaz ya da indirme parçayı zaten
    // yeniden bağlamışsa aramadan o kaynağı kullan (her cihaz ayrı arayıp
    // parçayı farklı yüklemelere bağlamasın).
    let dead = track.sourceId;
    const linked = await currentSourceId(track.id).catch(() => null);
    if (linked && linked !== track.sourceId) {
      try {
        info = await resolveCached(linked);
        announceRelink(track.id, linked);
      } catch (e2) {
        if (!isUnavailable(e2)) throw e2;
        dead = linked; // o bağlantı da ölü (ör. yanlış eşleşmiş "Outro") → ara
      }
    }
    if (!info) {
      const alternative = await findAlternative({ ...track, sourceId: dead });
      if (!alternative) throw e;
      info = await resolveCached(alternative);
    }
  }

  const stream = Extractor.pickStream(info.streams, quality());
  if (!stream) throw new Error("çalınabilir ses akışı yok");
  return { url: stream.url, local: false };
}

/**
 * ⛔ MASAÜSTÜ DERSİ (v1.8.8): her ağ çağrısına zaman aşımı. Zaman aşımsız zincir,
 * ağ takıldığında durumu kalıcı "yükleniyor"a düşürüyor ve oynat tuşunu
 * tamamen öldürüyordu.
 */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label}: zaman aşımı`)), ms)),
  ]);
}

function toRntp(item: QueueItem, url: string, gain: number): RntpTrack {
  return {
    id: item.uid,
    url,
    // Yerel yama okur (patches/): öğe çalmaya geçtiği anda, ses duyulmadan uygulanır.
    gain,
    title: item.title,
    artist: item.artist,
    // Bildirim ve kilit ekranı bu görseli büyütüyor → yüksek çözünürlük iste.
    artwork: bestThumb(item.thumbnail, 720),
    duration: item.durationMs > 0 ? item.durationMs / 1000 : undefined,
  };
}

/**
 * Öğeyi baştan yükleyip çalar. `false` dönerse bu arada daha yeni bir yükleme
 * başladı demektir (geç dönen eski çağrı durumu EZMEZ — masaüstü gotcha #6).
 */
export async function startItem(
  item: QueueItem,
  opts: { startMs?: number; autoplay?: boolean } = {}
): Promise<boolean> {
  const mine = ++loadToken;
  const pausesBefore = pauseCount();
  ++prepareToken;
  try {
    return await load(item, opts, mine, pausesBefore);
  } catch (e) {
    // Aynı parça yeniden denenirken eski denemenin hatası gelirse yenisini bozmasın.
    if (mine !== loadToken) return false;
    throw e;
  }
}

async function load(
  item: QueueItem,
  opts: { startMs?: number; autoplay?: boolean },
  mine: number,
  pausesBefore: number
): Promise<boolean> {
  await setupAudio();
  const gainReady = startGain(item);
  const { url, local } = await withTimeout(sourceFor(item), 20_000, "adres çözümü");
  if (mine !== loadToken) return false;
  // Yer tutucu (başlıksız) parça: bildirim boş kalmasın, çözümden gelen adı kullan.
  let shown = item;
  if (!item.title && !local) {
    const info = await resolveCached(item.sourceId).catch(() => null);
    if (info?.title) shown = { ...item, title: info.title, artist: info.artist, thumbnail: info.thumbnail ?? item.thumbnail };
  }
  const gain = await gainReady();
  const started = await withQueue(async () => {
    if (mine !== loadToken) return false;
    prepared = null;
    // ⛔ `reset` + `add` DEĞİL (ölçüldü): kuyruk bir an boşalınca servis ön plandan çıkıyor,
    // ekran kapalıyken geri dönemiyor ve müzik kilitsiz, ağsız kalıp duruyordu.
    await TrackPlayer.load(toRntp(shown, url, gain));
    loadedUid = item.uid;
    if (opts.startMs && opts.startMs > 0) await TrackPlayer.seekTo(opts.startMs / 1000);
    return mine === loadToken;
  });
  if (!started) return false;
  // Yüklenirken duraklatıldıysa (tuş, uyku) parça hazır bekler, çalmaya başlamaz.
  const autoplay = opts.autoplay !== false && pauseCount() === pausesBefore;
  if (!autoplay) await TrackPlayer.pause();
  else {
    // Yükleme "duraklatıldı" olayı üretip bekçinin niyetini düşürebiliyor; parça hiç
    // "çalıyor"a geçmezse (takılma) bekçi devre dışı kalırdı → niyet burada tazelenir.
    setWantPlaying(true);
    await TrackPlayer.play();
  }
  console.log(`[audio] ${autoplay ? "çalıyor" : "hazır"}: ${item.title} (${local ? "yerel dosya" : "akış"}, kazanç ${gain.toFixed(2)})`);
  return true;
}

/**
 * Sıradaki öğeyi track-player kuyruğuna ekler (boşluksuz geçiş için).
 * `null` → sıradaki yok (liste sonu, uyku "şarkı bitince", tekrar-tek).
 * Son istek geçerlidir: `null` da bekleyen hazırlığı iptal eder.
 * `false`: ağ yüzünden hazırlanamadı ve istek hâlâ geçerli → çağıran yeniden dener.
 * Bozuk parça yeniden DENENMEZ (her deneme alternatif araması demek); sırası gelince atlanır.
 */
export async function prepareUpcoming(next: { item: QueueItem; index: number } | null): Promise<boolean> {
  const mine = ++prepareToken;
  const owner = loadedUid;
  if (!owner) return true;
  const stale = () => mine !== prepareToken || loadedUid !== owner;
  try {
    if (!next) {
      await withQueue(async () => {
        if (stale()) return;
        prepared = null;
        await TrackPlayer.removeUpcomingTracks();
      });
      return true;
    }
    if (prepared?.uid === next.item.uid) {
      prepared = { ...prepared, index: next.index };
      return true;
    }
    // ⛔ BUG'DI: sıra değişince eski hazırlık, yenisinin adresi gelene dek kuyrukta duruyordu;
    // adres alınamazsa şarkı bitince sıradan çıkarılmış parça çalıyordu.
    if (prepared) {
      await withQueue(async () => {
        if (stale()) return;
        prepared = null;
        await TrackPlayer.removeUpcomingTracks();
      });
      if (stale()) return true;
    }
    const gainReady = startGain(next.item);
    const { url, local } = await withTimeout(sourceFor(next.item), 20_000, "sıradaki adres");
    if (stale()) return true;
    const gain = await gainReady();
    await withQueue(async () => {
      if (stale()) return;
      const before = prepared;
      // Geçiş olayı `add`'in hemen ardından gelebilir → sahiplik önce yazılır.
      prepared = { uid: next.item.uid, index: next.index, local };
      try {
        // Önce EKLE, sonra eskiyi çıkar: arada çalan biterse kuyruk boş kalıp yavaş
        // yola (kuyruk sonu → yeniden yükleme, 2-3 sn sessizlik) düşmesin.
        await TrackPlayer.add(toRntp(next.item, url, gain));
      } catch (e) {
        prepared = before;
        throw e;
      }
      const queue = await TrackPlayer.getQueue();
      const active = await TrackPlayer.getActiveTrackIndex();
      const old = queue
        .map((t, i) => ({ id: t.id as string, i }))
        .filter(({ id, i }) => i > (active ?? 0) && id !== next.item.uid)
        .map(({ i }) => i);
      if (old.length) await TrackPlayer.remove(old);
      console.log(`[audio] sıradaki hazır: ${next.item.title}`);
    });
    return true;
  } catch (e) {
    console.warn("[audio] sıradaki hazırlanamadı:", e instanceof Error ? e.message : e);
    return stale() || !isNetworkError(e);
  }
}

/** Şarkının sonuna bu kadar kala sıradakine dokunma: boşluksuz geçiş bozulmasın. */
const SWAP_MARGIN_S = 20;

/**
 * Akıştan hazırlanan sıradaki bu arada diske indi mi? Öyleyse at; çağıran dosyadan yeniden
 * hazırlar. Aynı şarkı iki kez inmez ve geçiş ağ kopsa da çalışır.
 */
export async function dropStreamedNext(uid: string): Promise<boolean> {
  if (!prepared || prepared.uid !== uid || prepared.local) return false;
  const { position, duration } = await TrackPlayer.getProgress();
  if (!(duration > 0) || duration - position < SWAP_MARGIN_S || prepared?.uid !== uid) return false;
  await dropPrepared();
  return true;
}

/** Kullanıcı "sonraki"ye bastı ve sıradaki zaten hazır → anında geç. */
export function skipToPrepared(): Promise<boolean> {
  return withQueue(async () => {
    if (!prepared) return false;
    const uid = prepared.uid;
    const q = await TrackPlayer.getQueue();
    const idx = q.findIndex((t) => t.id === uid);
    if (idx < 0) {
      prepared = null;
      return false;
    }
    ++loadToken;
    ++prepareToken;
    expectSkip = uid;
    await TrackPlayer.skip(idx);
    await TrackPlayer.play();
    return true;
  });
}

/** `skipToPrepared` kaynaklı geçişi doğal bitişten ayırmak için. */
let expectSkip: string | null = null;
export function consumeExpectedSkip(uid: string): boolean {
  if (expectSkip !== uid) return false;
  expectSkip = null;
  return true;
}

/**
 * Track-player hazırlanan öğeye geçti (doğal bitiş ya da skipToPrepared):
 * motor durumunu yeni öğeye taşır, eskisini kuyruktan atar.
 */
export async function adoptActive(uid: string): Promise<void> {
  loadedUid = uid;
  prepared = null;
  ++loadToken;
  ++prepareToken;
  await withQueue(async () => {
    if (loadedUid !== uid) return;
    const q = await TrackPlayer.getQueue();
    const idx = q.findIndex((t) => t.id === uid);
    if (idx > 0) await TrackPlayer.remove(Array.from({ length: idx }, (_, i) => i));
  }).catch((e) => console.warn("[audio] eski parça kuyruktan atılamadı:", e));
}

/** Eşitleme ayarı değişti: çalanı hemen, sıradakini yeniden hazırlayarak güncelle. */
export async function refreshGain(item: QueueItem): Promise<void> {
  if (loadedUid !== item.uid) return;
  const gain = await startGain(item)();
  if (loadedUid === item.uid) Extractor.setCurrentGain(item.uid, gain);
  await dropPrepared();
}

export function markUnloaded(): void {
  ++loadToken;
  ++prepareToken;
  loadedUid = null;
  prepared = null;
}

/**
 * Kuyruk yeni parçaya geçti ama o YÜKLENEMEDİ: önceki parça arkada çalmayı sürdürmesin.
 * ⛔ BUG'DI (emülatörde görüldü): çevrimdışıyken "sonraki" → ekranda yeni şarkı + "bağlantı
 * yok", kulakta ve bildirimde eskisi sürüyordu.
 */
export async function silenceStale(): Promise<void> {
  markUnloaded();
  await withQueue(() => TrackPlayer.pause()).catch(() => {});
}
