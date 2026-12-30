import { requireNativeModule } from "expo-modules-core";

import type { Track } from "../../src/types";

/** Tek bir çalınabilir ses akışı (NewPipeExtractor'dan). */
export interface AudioStreamInfo {
  itag: number;
  url: string;
  /** "M4A" | "WEBMA_OPUS" | … */
  format: string;
  mimeType: string;
  /** ortalama kbps */
  bitrate: number;
  contentLength: number;
  isProgressive: boolean;
}

export interface ResolvedTrack {
  id: string;
  sourceId: string;
  title: string;
  artist: string;
  durationMs: number;
  thumbnail?: string;
  streams: AudioStreamInfo[];
}

export interface LocalAudioProbe {
  mime: string;
  /** Kabın bildirdiği süre. */
  durationMs: number;
  /** Okunan son ses örneğinin zamanı; örnekler sonuna kadar okunamadıysa null. */
  audioMs: number | null;
  /** Yalnız ses örneklerinin toplamı (kapak ve etiketler hariç); okunamadıysa null. */
  audioBytes: number | null;
  /** Başlıkta yazan değer; kanıt değildir. */
  bitrateKbps: number | null;
  sampleRate: number | null;
  channels: number | null;
  bytes: number;
  title: string | null;
  artist: string | null;
  /** Baş, orta ve son çözülebildi mi? Denetim istenmediyse ya da yapılamadıysa "unknown". */
  integrity: "ok" | "failed" | "unknown";
}

interface Native {
  probeLocalAudio(uri: string, verify: boolean): Promise<LocalAudioProbe>;
  resolve(videoId: string): Promise<ResolvedTrack>;
  resolveMany(videoIds: string[], concurrency: number): Promise<(ResolvedTrack & { error?: string })[]>;
  radio(videoId: string, limit: number): Promise<Track[]>;
  search(query: string, limit: number, musicOnly: boolean): Promise<Track[]>;
  playlist(playlistUrl: string, limit: number): Promise<{ name: string; tracks: Track[] }>;
  searchPlaylists(query: string, limit: number): Promise<{ url: string; name: string }[]>;
  isIgnoringBatteryOptimizations(): boolean;
  scanLocal(limit: number): Promise<Track[]>;
  loudness(videoId: string): Promise<{ lufs: number; targetLufs: number }>;
  setSleepTimer(durationMs: number, fadeMs: number): boolean;
  setVoteState(trackId: string, direction: number | null, note: string | null, noteMs: number): boolean;
  setCurrentGain(trackId: string, gain: number): boolean;
  setBoost(gain: number): void;
  hasPlayRequest(): boolean;
  takePlayRequest(): boolean;
  dropStartNotification(): boolean;
  startHeadlessTask(taskKey: string): boolean;
  holdCpu(ms: number): void;
  stopIdleService(): boolean;
}

const native = requireNativeModule<Native>("ResonanceExtractor");

/** Bir videonun ses akışları. Hata fırlatır — çağıran yerde yakala. */
export const resolve = (videoId: string) => native.resolve(videoId);

/**
 * Toplu adres çözümü. Süre ölçümü (masaüstü): hazır olmanın %70'i adres çözümü,
 * indirme yalnız %30 → kuyruğu önden ısıtmak en büyük kaldıraç.
 */
export const resolveMany = (videoIds: string[], concurrency = 3) =>
  native.resolveMany(videoIds, concurrency);

/** YouTube Music radyosu — öneri motorunun YouTube kaynağı. */
export const radio = (videoId: string, limit = 50) => native.radio(videoId, limit);

/** Arama. `musicOnly` YT Music şarkı sekmesini kullanır (süre + sanatçı dolu). */
export const search = (query: string, limit = 20, musicOnly = true) =>
  native.search(query, limit, musicOnly);

export const playlist = (playlistUrl: string, limit = 500) => native.playlist(playlistUrl, limit);

/** Pil kısıtlamasından muaf mı? (arka planda kesintisiz çalma için) */
export const isIgnoringBatteryOptimizations = (): boolean => {
  try {
    return native.isIgnoringBatteryOptimizations();
  } catch {
    return true; // eski derleme: bilinmiyor → rahatsız etme
  }
};

/** YT Music çalma listesi araması (tür havuzu için küratörlü listeler). */
export const searchPlaylists = (query: string, limit = 8) => native.searchPlaylists(query, limit);

/**
 * Telefondaki müzik dosyaları. `source = "local"`, `sourceId` = content:// adresi
 * — masaüstündeki `localFiles.ts` ile aynı kimlik kuralı.
 */
export const scanLocal = (limit = 2000) => native.scanLocal(limit);

/** Yalnız uygulamanın kendi file:// dosyaları, ağ yok. `verify`: ayrıca çözülebildiğini denetler. */
export const probeLocalAudio = (uri: string, verify = false) => native.probeLocalAudio(uri, verify);

/**
 * ⭐ En iyi ses akışını seç.
 *
 * Masaüstünden FARKLI: orada rodio m4a'da paniklediği için ADTS zorunluydu
 * (CLAUDE.md gotcha #1). ExoPlayer opus/webm'i sorunsuz çalar → itag 251
 * (Opus ~160k) masaüstündeki 128k m4a'dan İYİ. Veri kotası için `preferSmall`.
 */
export type StreamQuality = "high" | "medium" | "low";

export function pickStream(
  streams: AudioStreamInfo[],
  quality: StreamQuality = "high"
): AudioStreamInfo | undefined {
  const usable = streams
    .filter((s) => s.isProgressive && !!s.url)
    .sort((a, b) => b.bitrate - a.bitrate);
  if (!usable.length) return undefined;
  if (quality === "high") return usable[0];
  if (quality === "low") return usable[usable.length - 1];
  // Orta: 100 kbps'i aşmayan en iyisi (ölçüldü: opus 250 ≈ 70 kbps). Yoksa en düşüğü.
  return usable.find((s) => s.bitrate > 0 && s.bitrate <= 100) ?? usable[usable.length - 1];
}

/**
 * YouTube'un kendi ses yüksekliği ölçümü (`trackAbsoluteLoudnessLkfs`).
 * Masaüstü aynı değeri ffmpeg ile dosyadan ölçüyor; hedef ikisinde de −14 LUFS.
 */
export const loudness = (videoId: string) => native.loudness(videoId);

// ── Çalma servisi (patches/ → ResonanceControl.kt) ─────────────────────────

/** Süre dolunca duraklatır, son `fadeMs`'te kısar. 0 = iptal. `false` = servis henüz yok. */
export const setSleepTimer = (durationMs: number, fadeMs: number): boolean => native.setSleepTimer(durationMs, fadeMs);
/** Uyku zamanlayıcısı duraklattığında gelen cihaz olayı. */
export const SLEEP_FINISHED_EVENT = "resonance-sleep-finished";

/** Kilit ekranı: dolu başparmak (`null` = değiştirme) + sanatçı satırında kısa yazı. */
export const setVoteState = (trackId: string, direction: 1 | -1 | 0 | null, note: string | null, noteMs = 2000): boolean =>
  native.setVoteState(trackId, direction, note, noteMs);

/** Çalan parçanın eşitleme kazancı — yalnız kullanıcı ayarı değiştirince. */
export const setCurrentGain = (trackId: string, gain: number): boolean => native.setCurrentGain(trackId, gain);

/** Ses yükseltici, doğrusal (1 = kapalı, en çok 2 = +6 dB). Servis kurulmadan da çağrılabilir. */
export const setBoost = (gain: number): void => native.setBoost(gain);

export const startHeadlessTask = (taskKey: string): boolean => native.startHeadlessTask(taskKey);

/** Çalmıyorken (ağ bekleme, indirme) işlemciyi en çok `ms` uyanık tut; 0 bırakır. */
export const holdCpu = (ms: number): void => native.holdCpu(ms);

/** Kulaklıktan "oynat" isteği bekliyor mu? (tüketmez) */
export const hasPlayRequest = (): boolean => native.hasPlayRequest();

/** Çalma servisini kulaklığın "oynat" tuşu mu açtı? Bir kez `true` döner. */
export const takePlayRequest = (): boolean => native.takePlayRequest();

/** Kuyruk boş: kulaklıkla açılan servisin geçici bildirimini kaldırır. */
export const dropStartNotification = (): boolean => native.dropStartNotification();

/** Yeniden başlatılmış ama çalacak bir şeyi olmayan çalma servisini kapatır; oynatıcı kuruluysa dokunmaz. */
export const stopIdleService = (): boolean => native.stopIdleService();
