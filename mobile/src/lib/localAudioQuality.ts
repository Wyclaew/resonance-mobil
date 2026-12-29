import * as Crypto from "expo-crypto";
import { File } from "expo-file-system";
import * as Extractor from "../../modules/resonance-extractor";
import { getDb } from "./db";
import { audioDir } from "./downloads";
import { assessAudio, codec, replacementAllowed, REPLACE_CACHE_SQL, type AudioAssessment, type AudioProbe } from "./localAudioQualityPolicy";

interface CacheRow {
  track_id: string;
  file_path: string;
  bytes: number;
  format: string | null;
  title: string;
  artist: string;
  duration_ms: number;
}
export interface DownloadQualityFinding extends CacheRow {
  assessment: AudioAssessment;
  probe: AudioProbe | null;
}

export async function inspectDownloadedQuality(): Promise<DownloadQualityFinding[]> {
  const db = await getDb();
  const rows = await db.select<CacheRow[]>(`SELECT c.track_id, c.file_path, c.bytes, c.format, t.title, t.artist, t.duration_ms
    FROM cache c JOIN tracks t ON t.id = c.track_id WHERE c.downloaded = 1 ORDER BY t.title`);
  const findings: DownloadQualityFinding[] = [];
  for (const row of rows) {
    let probe: AudioProbe | null = null;
    try { probe = await Extractor.probeLocalAudio(row.file_path); } catch { /* missing or unsupported */ }
    const consistent = probe && probe.bytes === row.bytes && row.duration_ms > 0 &&
      Math.abs(probe.durationMs - row.duration_ms) <= 3000;
    findings.push({ ...row, probe, assessment: consistent && probe ? assessAudio(probe) : "unknown" });
  }
  return findings;
}

/** Only a file explicitly selected by the user. No source lookup or network activity. */
export async function validateLocalReplacement(finding: DownloadQualityFinding, uri: string): Promise<boolean> {
  if (!finding.probe) return false;
  const next = await Extractor.probeLocalAudio(uri);
  return replacementAllowed({ title: finding.title, artist: finding.artist, durationMs: finding.duration_ms }, finding.probe, next);
}

export async function replaceWithLocalAudio(finding: DownloadQualityFinding, uri: string, active: () => boolean): Promise<boolean> {
  if (active() || finding.assessment !== "low" || !finding.probe) return false;
  const old = await Extractor.probeLocalAudio(finding.file_path);
  const picked = await Extractor.probeLocalAudio(uri);
  const expected = { title: finding.title, artist: finding.artist, durationMs: finding.duration_ms };
  if (old.bytes !== finding.bytes || !replacementAllowed(expected, old, picked)) return false;
  const from = new File(uri);
  const ext = from.extension.toLowerCase();
  const family = codec(picked.mime);
  if (!(family === "opus" && [".opus", ".ogg", ".webm"].includes(ext) ||
        family === "aac" && [".m4a", ".aac", ".mp4"].includes(ext) ||
        family === "mp3" && ext === ".mp3")) return false;
  const target = new File(audioDir(), `quality-${Crypto.randomUUID()}${ext}`);
  if (target.exists) return false;
  let published = false;
  let outcomeUnknown = false;
  try {
    await from.copy(target);
    const copied = await Extractor.probeLocalAudio(target.uri);
    if (copied.bytes !== picked.bytes || !replacementAllowed(expected, old, copied) || active()) return false;
    const db = await getDb();
    // No track/playlist/history changes. Compare-and-swap ensures stale scans cannot overwrite
    // another download. Original remains on disk as a safety copy, including if already playing.
    if (active()) return false;
    // If the connection fails after a possible commit, retain the new file too; never
    // remove something the database might now reference.
    outcomeUnknown = true;
    const result = await db.execute(REPLACE_CACHE_SQL,
      [target.uri, copied.bytes, copied.mime, finding.track_id, finding.file_path, finding.bytes,
        finding.format, finding.title, finding.artist, finding.duration_ms]);
    outcomeUnknown = false;
    published = result.rowsAffected === 1;
    return published;
  } finally {
    if (!published && !outcomeUnknown && target.exists) target.delete();
  }
}
