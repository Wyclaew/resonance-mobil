import * as Crypto from "expo-crypto";
import { File, Paths } from "expo-file-system";
import * as Extractor from "../../modules/resonance-extractor";
import { getDb } from "./db";
import { audioDir, rollbackFiles } from "./downloads";
import { assessAudio, codec, replacementVerdict, type AudioAssessment, type AudioProbe, type ReplacementVerdict } from "./localAudioQualityPolicy";
import { discardRollback, listRollbacks, swapWithRollback, undoRollback, type RollbackEntry, type UndoResult } from "./qualityRollback";

interface CacheRow {
  track_id: string;
  file_path: string;
  bytes: number;
  format: string | null;
  source: string;
  source_id: string;
  title: string;
  artist: string;
  duration_ms: number;
}
export interface DownloadQualityFinding extends CacheRow {
  assessment: AudioAssessment;
  probe: AudioProbe | null;
}

/** Değiştirme, geri alma ve kayıt temizliği üst üste binmesin. */
let lock: Promise<unknown> = Promise.resolve();
function exclusive<T>(job: () => Promise<T>): Promise<T> {
  const run = lock.then(job, job);
  lock = run.catch(() => {});
  return run;
}

export async function inspectDownloadedQuality(): Promise<DownloadQualityFinding[]> {
  const db = await getDb();
  const rows = await db.select<CacheRow[]>(`SELECT c.track_id, c.file_path, c.bytes, c.format, t.source, t.source_id, t.title, t.artist, t.duration_ms
    FROM cache c JOIN tracks t ON t.id = c.track_id WHERE c.downloaded = 1 ORDER BY t.title`);
  const findings: DownloadQualityFinding[] = [];
  for (const row of rows) {
    let probe: AudioProbe | null = null;
    try { probe = await Extractor.probeLocalAudio(row.file_path); } catch { /* dosya yok ya da desteklenmiyor */ }
    const consistent = probe && probe.bytes === row.bytes && row.duration_ms > 0 &&
      Math.abs(probe.durationMs - row.duration_ms) <= 3000;
    findings.push({ ...row, probe, assessment: consistent && probe ? assessAudio(probe) : "unknown" });
  }
  return findings;
}

const expectedOf = (f: DownloadQualityFinding) => ({ title: f.title, artist: f.artist, durationMs: f.duration_ms });

/** Yalnız kullanıcının seçtiği dosya. Kaynak araması ve ağ yok. */
export async function validateLocalReplacement(finding: DownloadQualityFinding, uri: string): Promise<ReplacementVerdict> {
  if (!finding.probe) return "unknown";
  return replacementVerdict(expectedOf(finding), finding.probe, await Extractor.probeLocalAudio(uri, true));
}

/** Seçicinin ÖNBELLEĞE aldığı kopyayı siler; kullanıcının kendi dosyasına dokunmaz. */
export function forgetPicked(uri: string): void {
  try {
    if (uri.startsWith(Paths.cache.uri)) new File(uri).delete();
  } catch { /* sistem önbelleği kendisi de boşaltır */ }
}

const EXTENSIONS: Record<string, string[]> = {
  opus: [".opus", ".ogg", ".webm"],
  aac: [".m4a", ".aac", ".mp4"],
  mp3: [".mp3"],
};

/** `active`: şarkı çalıyor, sıradaki olarak hazır ya da iniyor mu? Her adımda yeniden sorulur. */
export function replaceWithLocalAudio(finding: DownloadQualityFinding, uri: string, active: () => boolean): Promise<boolean> {
  return exclusive(async () => {
    if (active() || finding.assessment !== "low" || !finding.probe) return false;
    const old = await Extractor.probeLocalAudio(finding.file_path);
    const picked = await Extractor.probeLocalAudio(uri);
    const from = new File(uri);
    const ext = from.extension.toLowerCase();
    if (old.bytes !== finding.bytes || !EXTENSIONS[codec(picked.mime)]?.includes(ext)) return false;
    const target = new File(audioDir(), `quality-${Crypto.randomUUID()}${ext}`);
    const record = {
      trackId: finding.track_id, source: finding.source, sourceId: finding.source_id, title: finding.title, artist: finding.artist, durationMs: finding.duration_ms,
      oldPath: finding.file_path, oldBytes: finding.bytes, oldFormat: finding.format,
      newPath: target.uri, newBytes: picked.bytes, newFormat: picked.mime,
    };
    return swapWithRollback(await getDb(), rollbackFiles, record, async () => {
      await from.copy(target);
      // Denetlenen, yerine konacak kopyanın kendisidir.
      const copied = await Extractor.probeLocalAudio(target.uri, true);
      return copied.bytes === picked.bytes && copied.mime === picked.mime &&
        replacementVerdict(expectedOf(finding), old, copied) === "allowed" && !active();
    });
  });
}

export const pendingRollbacks = (): Promise<RollbackEntry[]> =>
  exclusive(async () => listRollbacks(await getDb(), rollbackFiles));

export const undoReplacement = (trackId: string, active: () => boolean): Promise<UndoResult | "active"> =>
  exclusive(async () => (active() ? "active" : undoRollback(await getDb(), rollbackFiles, trackId)));

/** Eski kopyayı siler. Çalıcı hâlâ onu tutuyor olabilir; şarkı etkinken silinmez. */
export const keepReplacement = (trackId: string, active: () => boolean): Promise<boolean> =>
  exclusive(async () => {
    if (active()) return false;
    await discardRollback(await getDb(), rollbackFiles, trackId);
    return true;
  });
