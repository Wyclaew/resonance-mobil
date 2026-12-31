/** Kodlama ölçüleri yalnız eleme işaretidir; duyulan kaliteyi ya da kaynağı kanıtlamaz. */
export interface AudioProbe {
  mime: string;
  durationMs: number;
  /** Okunan son ses örneğinin zamanı; örnekler sonuna kadar okunamadıysa null. */
  audioMs: number | null;
  /** Yalnız ses örneklerinin toplamı (kapak ve etiketler hariç); okunamadıysa null. */
  audioBytes: number | null;
  /** Başlıkta yazan bit hızı; kanıt değildir. */
  bitrateKbps: number | null;
  sampleRate: number | null;
  channels: number | null;
  bytes: number;
  title: string | null;
  artist: string | null;
  integrity: "ok" | "failed" | "unknown";
}
export type AudioAssessment = "low" | "borderline" | "acceptable" | "unknown";
/** `unknown`: karşılaştırmaya yetecek bilgi yok. Yalnız `allowed` değiştirmeye izin verir. */
export type ReplacementVerdict = "allowed" | "mismatch" | "unknown";

const MIN_GAIN_KBPS = 24;
const positive = (v: number | null | undefined): v is number => v != null && Number.isFinite(v) && v > 0;

export function codec(mime: string): "opus" | "aac" | "mp3" | "flac" | "unknown" {
  if (mime === "audio/opus") return "opus";
  if (["audio/mp4a-latm", "audio/aac"].includes(mime)) return "aac";
  if (mime === "audio/mpeg") return "mp3";
  if (mime === "audio/flac") return "flac";
  return "unknown";
}

/** Başlıktaki süre ile gerçekten okunan sesin süresi uyuşuyor mu? */
function durationProven(p: AudioProbe): boolean {
  return positive(p.durationMs) && positive(p.audioMs) &&
    Math.abs(p.durationMs - p.audioMs) <= Math.max(2000, p.durationMs * 0.02);
}

/**
 * Ses örneklerinden ölçülen ortalama. Başlıktaki değer KULLANILMAZ: 160 yazıp 64 taşıyan
 * dosya var; değişken bit hızında ise başlık yalnız ilk karenin hızını verebiliyor.
 */
export function measuredKbps(p: AudioProbe): number | null {
  return positive(p.audioBytes) && positive(p.bytes) && p.audioBytes <= p.bytes && durationProven(p) ? (p.audioBytes * 8) / p.durationMs : null;
}

/** Ölçüm yoksa dosya boyutundan gelen ÜST SINIR (kapak ve etiketler dahil). */
export function effectiveKbps(p: AudioProbe): number | null {
  const measured = measuredKbps(p);
  if (measured !== null) return measured;
  return positive(p.bytes) && positive(p.durationMs) ? (p.bytes * 8) / p.durationMs : null;
}

export function assessAudio(p: AudioProbe): AudioAssessment {
  const c = codec(p.mime);
  const kbps = effectiveKbps(p);
  if (c === "unknown" || kbps === null || p.channels !== 2 || p.integrity === "failed") return "unknown";
  const measured = measuredKbps(p) !== null;
  if (c === "flac") return measured ? "acceptable" : "unknown";
  const lowFloor = c === "opus" ? 64 : 96;
  const normalFloor = c === "opus" ? 96 : 128;
  // Üst sınır bile düşükse dosya düşüktür; yüksek üst sınır ise hiçbir şey kanıtlamaz.
  if (kbps < lowFloor) return "low";
  if (!measured) return "unknown";
  return kbps < normalFloor ? "borderline" : "acceptable";
}

const normalize = (s: string | null) => (s ?? "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Temkinli: etiket, süre, kanal, örnekleme hızı, biçim, çözülebilirlik ve ölçülen bit hızı.
 * Etiket yanlış olabilir; aynı kayıt olduğunu ayrıca kullanıcı onaylar. Düşük kaliteden
 * yüksek bit hızına yeniden kodlanmış dosya buradan AYIRT EDİLEMEZ.
 */
export function replacementVerdict(
  expected: { title: string; artist: string; durationMs: number },
  old: AudioProbe,
  next: AudioProbe,
): ReplacementVerdict {
  const family = codec(old.mime);
  if (next.integrity === "failed") return "mismatch";
  if (![expected.title, expected.artist, next.title, next.artist].every((s) => normalize(s)) ||
      ![expected.durationMs, old.durationMs, next.durationMs, old.bytes, next.bytes, old.channels,
        next.channels, old.sampleRate, next.sampleRate].every(positive) ||
      family === "unknown" || codec(next.mime) === "unknown" ||
      next.integrity !== "ok" || measuredKbps(next) === null) return "unknown";
  const oldRate = effectiveKbps(old);
  const nextRate = measuredKbps(next);
  const same = normalize(expected.title) === normalize(next.title) &&
    normalize(expected.artist) === normalize(next.artist) &&
    Math.abs(old.durationMs - expected.durationMs) <= 3000 &&
    Math.abs(next.durationMs - old.durationMs) <= Math.max(2000, old.durationMs * 0.01) &&
    next.channels === old.channels && next.sampleRate! >= old.sampleRate! &&
    family !== "flac" && codec(next.mime) === family;
  // Eski hız yalnız üst sınır olsa da fark güvenli yönde kalır (gerçek fark daha büyüktür).
  return same && assessAudio(old) === "low" && assessAudio(next) === "acceptable" &&
    oldRate !== null && nextRate !== null && nextRate >= oldRate + MIN_GAIN_KBPS ? "allowed" : "mismatch";
}

export const replacementAllowed = (...args: Parameters<typeof replacementVerdict>): boolean =>
  replacementVerdict(...args) === "allowed";

/** Yalnız önbellek satırı, karşılaştır-ve-değiştir. Parça, geçmiş ve listeler aynı kalır. */
export const REPLACE_CACHE_SQL = `UPDATE cache SET file_path = $1, bytes = $2, format = $3
  WHERE track_id = $4 AND file_path = $5 AND bytes = $6 AND downloaded = 1
  AND format IS $7 AND EXISTS (SELECT 1 FROM tracks t WHERE t.id = $4
    AND t.title = $8 AND t.artist = $9 AND t.duration_ms = $10
    AND t.source = $11 AND t.source_id = $12)`;
