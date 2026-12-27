/**
 * "Şu an çalıyor" işareti (diskte). Süreç uyarısız ölürse bir sonraki açılış, müziğin
 * kullanıcı durdurmadan kesildiğini buradan anlar (`recover.ts`). Bilinçli ya da sistem
 * kaynaklı her duraklatmada silinir.
 */
const KEY = "resonance.playingAt";

const storage = () => (globalThis as { localStorage?: Storage }).localStorage;

export function markPlaying(on: boolean): void {
  try {
    if (on) storage()?.setItem(KEY, String(Date.now()));
    else storage()?.removeItem(KEY);
  } catch {
    /* depo yoksa yalnız kendiliğinden sürdürme çalışmaz */
  }
}

/** Son işaretten beri geçen süre; işaret yoksa `null`. */
export function playingAgeMs(): number | null {
  const at = Number(storage()?.getItem(KEY) ?? 0);
  return at > 0 ? Date.now() - at : null;
}

/** Bundan eski işaret "az önce çalıyordu" sayılmaz: saatler sonra kendiliğinden ses açılmasın. */
const FRESH_MS = 5 * 60_000;
/** Sürdürür sürdürmez yeniden ölüyorsa döngüye girme. */
const RETRY_GAP_MS = 2 * 60_000;

/** Yarıda kesilen müzik kendiliğinden sürdürülsün mü? */
export function canRecover(markAgeMs: number, sinceLastRecoveryMs: number): boolean {
  return markAgeMs <= FRESH_MS && sinceLastRecoveryMs >= RETRY_GAP_MS;
}
