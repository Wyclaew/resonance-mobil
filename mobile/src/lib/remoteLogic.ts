/**
 * Uzaktan kumandanın SAF hesapları (ağ ve React yok → `test/remoteLogic.test.mjs`).
 *
 * Bütün zamanlar SUNUCU saatine çevrilir: telefonun ya da bilgisayarın saati
 * şaşarsa çubuk "eski satır" diye kaybolmasın, ölü satır da canlı görünmesin.
 */

/** Çalıyor görünen satır bu kadar süre yazılmadıysa uygulama kapanmış sayılır. */
export const PLAYING_STALE_MS = 3 * 60 * 1000;
/** Duraklatılmış cihaz bu süre gösterilmeye devam eder (geri açabilmek için). */
export const PAUSED_VISIBLE_MS = 12 * 60 * 60 * 1000;
/** Yerel yazım ile buluta çıkış arasındaki olağan gecikme (senkron 8 sn+ bekletiyor). */
const PUSH_DELAY_MAX_MS = 60_000;

export interface PlaybackLike {
  deviceName: string;
  title: string;
  playing: boolean;
  positionMs: number;
  durationMs: number;
  /** Satırın yazıldığı an, sunucu saatiyle (bkz. rowTime). */
  updatedAt: number;
}

/**
 * Satırın gerçek yazılma anı. `updated_at` cihaz saatidir, `synced_at` sunucu
 * saati. İkisi olağan gecikme kadar yakınsa cihaz saati doğrudur ve konum
 * tahmini için daha isabetlidir; değilse sunucununkine güvenilir.
 */
export function rowTime(updatedAt: number, syncedAt: string | null | undefined): number {
  const synced = syncedAt ? Date.parse(syncedAt) : NaN;
  if (!Number.isFinite(synced)) return updatedAt;
  const delay = synced - updatedAt;
  return delay >= 0 && delay <= PUSH_DELAY_MAX_MS ? updatedAt : synced;
}

/** Sunucu − telefon saat farkı; HTTP `Date` başlığından. Okunamazsa `null`. */
export function clockOffset(dateHeader: string | null, sentAt: number, receivedAt: number): number | null {
  const server = dateHeader ? Date.parse(dateHeader) : NaN;
  if (!Number.isFinite(server)) return null;
  return server - (sentAt + receivedAt) / 2;
}

/** Komutu yalnız masaüstü dinliyor (`remote.ts`); telefon satırı kumanda edilemez. */
function acceptsCommands(deviceName: string): boolean {
  return deviceName !== "Android" && deviceName !== "iOS";
}

export function isVisible(p: PlaybackLike, now: number): boolean {
  if (!p.title || !acceptsCommands(p.deviceName)) return false;
  return now - p.updatedAt < (p.playing ? PLAYING_STALE_MS : PAUSED_VISIBLE_MS);
}

/** Çalan cihaz öncelikli; yoksa en son duraklatılan. */
export function pickDevice<T extends PlaybackLike>(rows: T[], now: number): T | null {
  const visible = rows.filter((p) => isVisible(p, now)).sort((a, b) => b.updatedAt - a.updatedAt);
  return visible.find((p) => p.playing) ?? visible[0] ?? null;
}

/** Tahmini konum: çalıyorsa son yazımdan beri geçen süre eklenir. */
export function estimatedPosition(p: PlaybackLike, now: number): number {
  const pos = p.playing ? p.positionMs + Math.max(0, now - p.updatedAt) : p.positionMs;
  return Math.max(0, p.durationMs ? Math.min(p.durationMs, pos) : pos);
}

/**
 * Uzak oyun durumu:
 *  - `pending`   komut bulutta, bilgisayar henüz almadı
 *  - `delivered` bilgisayar komutu aldı (satırı sildi); sonucu bilinmiyor
 *  - `counted`   bilgisayarın BU ŞARKIYA yazdığı oy bulutta görüldü
 *  - `noReply`   süre doldu, komut geri çekildi
 *  - `failed`    komut buluta yazılamadı
 */
export type VotePhase = "pending" | "delivered" | "counted" | "noReply" | "failed";

/** Bilgisayar bu sürede komutu almazsa "yanıt vermedi" denir ve komut geri çekilir. */
export const VOTE_REPLY_MS = 15_000;
/** Oyun buluta çıkması için beklenen süre (masaüstü senkronu 8 sn+ bekletiyor). */
export const VOTE_COUNT_MS = 45_000;
/** Masaüstü 60 sn'den eski komutu UYGULAMADAN siler; oy komuttan bundan eski olamaz. */
const COMMAND_MAX_AGE_MS = 60_000;

export interface CloudVote {
  track_id: string;
  device_id: string | null;
  value: number;
  created_at: number;
}

/**
 * Komut hangi şarkıya verildiyse yalnız o şarkının oyu "sayıldı" demektir:
 * bilgisayar bu arada sıradakine geçtiyse oy başka şarkıya yazılmıştır.
 */
export function isVoteCounted(
  rows: CloudVote[],
  want: { trackId: string; deviceId: string; dir: 1 | -1; sentAt: number }
): boolean {
  return rows.some(
    (r) =>
      r.track_id === want.trackId &&
      r.device_id === want.deviceId &&
      Math.sign(Number(r.value)) === want.dir &&
      Number(r.created_at) >= want.sentAt - COMMAND_MAX_AGE_MS
  );
}

/** Bir yoklamadan sonraki durum. `waited` = komut gönderileli geçen süre. */
export function nextVotePhase(
  phase: VotePhase,
  seen: { commandGone: boolean; counted: boolean },
  waited: number
): VotePhase {
  if (phase !== "pending" && phase !== "delivered") return phase;
  if (seen.counted) return "counted";
  if (phase === "pending") {
    if (seen.commandGone) return "delivered";
    return waited >= VOTE_REPLY_MS ? "noReply" : "pending";
  }
  return "delivered";
}
