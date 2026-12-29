/** Encoded metadata is a screening signal, not proof of perceptual quality or provenance. */
export interface AudioProbe {
  mime: string;
  durationMs: number;
  bitrateKbps: number | null;
  sampleRate: number | null;
  channels: number | null;
  bytes: number;
  title: string | null;
  artist: string | null;
}
export type AudioAssessment = "low" | "borderline" | "acceptable" | "unknown";
export function codec(mime: string): "opus" | "aac" | "mp3" | "flac" | "unknown" {
  if (mime === "audio/opus") return "opus";
  if (["audio/mp4a-latm", "audio/aac"].includes(mime)) return "aac";
  if (mime === "audio/mpeg") return "mp3";
  if (mime === "audio/flac") return "flac";
  return "unknown";
}
export function effectiveKbps(p: AudioProbe): number | null {
  if (p.bitrateKbps != null && Number.isFinite(p.bitrateKbps) && p.bitrateKbps > 0) return p.bitrateKbps;
  // Actual file bytes / duration is only an upper-bound estimate due to container/tag overhead.
  if (!Number.isFinite(p.bytes) || !Number.isFinite(p.durationMs) || p.bytes <= 0 || p.durationMs <= 0) return null;
  return p.bytes * 8 / p.durationMs;
}
export function assessAudio(p: AudioProbe): AudioAssessment {
  const c = codec(p.mime);
  const kbps = effectiveKbps(p);
  if (c === "unknown" || kbps === null || p.channels !== 2) return "unknown";
  if (c === "flac") return "acceptable";
  const lowFloor = c === "opus" ? 64 : 96;
  const normalFloor = c === "opus" ? 96 : 128;
  // A low file-average is useful as an upper bound, but a large container/tag
  // overhead can make a low-quality recording look high. Do not call it acceptable.
  if (kbps < lowFloor) return "low";
  if (!p.bitrateKbps || p.bitrateKbps <= 0) return "unknown";
  return kbps < normalFloor ? "borderline" : "acceptable";
}
const normalize = (s: string | null) => (s ?? "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
/** Conservative: tags, timing, channels, sample rate, codec, and meaningful bitrate increase.
 * Tags can be wrong; caller must also ask the owner to confirm it is the same recording.
 * No automatic cross-codec comparison or re-encoding. */
export function replacementAllowed(
  expected: { title: string; artist: string; durationMs: number },
  old: AudioProbe,
  next: AudioProbe,
): boolean {
  const oldRate = effectiveKbps(old);
  const nextRate = effectiveKbps(next);
  if (!normalize(expected.title) || !normalize(expected.artist) ||
      normalize(expected.title) !== normalize(next.title) ||
      normalize(expected.artist) !== normalize(next.artist)) return false;
  if (![expected.durationMs, old.durationMs, next.durationMs, old.bytes, next.bytes].every((v) => Number.isFinite(v) && v > 0) ||
      Math.abs(old.durationMs - expected.durationMs) > 3000 ||
      Math.abs(next.durationMs - old.durationMs) > Math.max(2000, old.durationMs * 0.01)) return false;
  if (!old.channels || !next.channels || !old.sampleRate || !next.sampleRate ||
      ![old.channels, next.channels, old.sampleRate, next.sampleRate].every((v) => Number.isFinite(v) && v > 0) ||
      next.channels !== old.channels || next.sampleRate < old.sampleRate) return false;
  const family = codec(old.mime);
  if (family === "unknown" || family === "flac" || codec(next.mime) !== family) return false;
  // A known encoded bitrate is required for the replacement, not merely an inflated file.
  return assessAudio(old) === "low" && assessAudio(next) === "acceptable" &&
    oldRate !== null && nextRate !== null && next.bitrateKbps !== null &&
    nextRate >= oldRate + 24;
}

/** Cache-only compare-and-swap. Old recording, identity and metadata remain intact. */
export const REPLACE_CACHE_SQL = `UPDATE cache SET file_path = $1, bytes = $2, format = $3
  WHERE track_id = $4 AND file_path = $5 AND bytes = $6 AND downloaded = 1
  AND format IS $7 AND EXISTS (SELECT 1 FROM tracks t WHERE t.id = $4
    AND t.title = $8 AND t.artist = $9 AND t.duration_ms = $10)`;
