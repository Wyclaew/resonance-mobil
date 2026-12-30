/**
 * Kalite değişiminin geri dönüş kaydı.
 *
 * Kayıt `settings` tablosunda, parça başına bir satır (şema masaüstünün; yeni tablo yok).
 * Anahtar senkronun beyaz listesinde olmadığı için bu cihazda kalır. Kayıt dosya
 * kopyalanmadan ÖNCE yazılır: uygulama hangi adımda ölürse ölsün eski dosya korunur ve
 * `listRollbacks` veritabanına bakıp gerçekte ne olduğunu anlar.
 *
 * Veritabanı ve dosyalar dışarıdan verilir; testler gerçek SQLite ile koşar.
 */
import type { DbLike } from "./db";
import { REPLACE_CACHE_SQL } from "./localAudioQualityPolicy";

export interface RollbackRecord {
  trackId: string;
  source: string;
  sourceId: string;
  title: string;
  artist: string;
  durationMs: number;
  oldPath: string;
  oldBytes: number;
  oldFormat: string | null;
  newPath: string;
  newBytes: number;
  newFormat: string;
}
export interface RollbackEntry extends RollbackRecord {
  /** false: şarkı bu arada başka dosyaya geçti; yalnız eski kopya silinebilir. */
  undoable: boolean;
}
export interface RollbackFiles {
  /** Dosya yoksa null. */
  size: (path: string) => number | null;
  remove: (path: string) => void;
}
export type UndoResult = "undone" | "missing" | "changed" | "none";

const PREFIX = "local.qualityRollback.";
const PREFIX_WHERE = `substr(key, 1, ${PREFIX.length}) = '${PREFIX}'`;
const nameOf = (path: string) => path.split("/").pop() ?? "";

function parse(value: string | null): RollbackRecord | null {
  try {
    const r = JSON.parse(value ?? "null") as RollbackRecord | null;
    return r && r.trackId && r.oldPath && r.newPath ? r : null;
  } catch {
    return null;
  }
}

async function records(db: DbLike): Promise<RollbackRecord[]> {
  const rows = await db.select<{ value: string | null }[]>(`SELECT value FROM settings WHERE ${PREFIX_WHERE}`);
  return rows.map((r) => parse(r.value)).filter((r) => r !== null);
}

async function recordOf(db: DbLike, trackId: string): Promise<RollbackRecord | null> {
  const rows = await db.select<{ value: string | null }[]>(`SELECT value FROM settings WHERE key = $1`, [PREFIX + trackId]);
  return parse(rows[0]?.value ?? null);
}

async function forget(db: DbLike, trackId: string): Promise<void> {
  await db.execute(`DELETE FROM settings WHERE key = $1`, [PREFIX + trackId]);
}

/** Legacy candidate records without source identity stay protected but cannot be restored. */
async function identityMatches(db: DbLike, r: RollbackRecord): Promise<boolean> {
  if (!r.source || !r.sourceId) return false;
  const rows = await db.select<{ id: string }[]>(
    `SELECT id FROM tracks WHERE id = $1 AND source = $2 AND source_id = $3
      AND title = $4 AND artist = $5 AND duration_ms = $6`,
    [r.trackId, r.source, r.sourceId, r.title, r.artist, r.durationMs]
  );
  return rows.length === 1;
}

async function cachePathOf(db: DbLike, trackId: string): Promise<string | null> {
  const rows = await db.select<{ file_path: string }[]>(`SELECT file_path FROM cache WHERE track_id = $1`, [trackId]);
  return rows[0]?.file_path ?? null;
}

/** Hiçbir şarkının ve geri dönüş kaydının göstermediği dosyayı siler. */
async function removeUnused(db: DbLike, files: RollbackFiles, path: string): Promise<void> {
  if ((await referencedNames(db)).has(nameOf(path))) return;
  try {
    if (files.size(path) !== null) files.remove(path);
  } catch {
    /* silinemezse yetim dosya temizliği sonra yeniden dener */
  }
}

/**
 * Silinmemesi gereken dosya adları: önbellekteki dosyalar ve geri dönüş kopyaları.
 * TEK sorgu: iki ayrı okuma arasında geri alma biterse eski dosya sahipsiz görünürdü.
 */
export async function referencedNames(db: DbLike): Promise<Set<string>> {
  const rows = await db.select<{ path: string | null; record: string | null }[]>(
    `SELECT file_path AS path, NULL AS record FROM cache
     UNION ALL SELECT NULL, value FROM settings WHERE ${PREFIX_WHERE}`
  );
  const names = new Set<string>();
  for (const row of rows) {
    if (row.path) names.add(nameOf(row.path));
    const r = parse(row.record);
    if (r) names.add(nameOf(r.oldPath)).add(nameOf(r.newPath));
  }
  return names;
}

/**
 * Yeni dosyayı yerine koyar. `prepare` dosyayı kopyalar ve denetler; false dönerse ya da
 * şarkının satırı bu arada değiştiyse yeni dosya silinir, eskiye dokunulmaz.
 */
export async function swapWithRollback(
  db: DbLike,
  files: RollbackFiles,
  record: RollbackRecord,
  prepare: () => Promise<boolean>
): Promise<boolean> {
  if (await recordOf(db, record.trackId)) return false; // önceki değişim sonuçlanmadı
  if (files.size(record.newPath) !== null) return false;
  await db.execute(
    `INSERT INTO settings (key, value, updated_at, deleted) VALUES ($1, $2, $3, 0)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, deleted = 0`,
    [PREFIX + record.trackId, JSON.stringify(record), Date.now()]
  );
  const abandon = async () => {
    await forget(db, record.trackId);
    await removeUnused(db, files, record.newPath);
  };
  let ready: boolean;
  try {
    ready = await prepare();
  } catch (e) {
    await abandon();
    throw e;
  }
  if (!ready) {
    await abandon();
    return false;
  }
  // Burada hata çıkarsa yazılıp yazılmadığı belli değildir: kayıt ve iki dosya da kalır,
  // `listRollbacks` sonradan veritabanına bakıp karar verir.
  const result = await db.execute(REPLACE_CACHE_SQL, [
    record.newPath, record.newBytes, record.newFormat, record.trackId, record.oldPath,
    record.oldBytes, record.oldFormat, record.title, record.artist, record.durationMs, record.source, record.sourceId,
  ]);
  if (result.rowsAffected === 1) return true;
  await abandon();
  return false;
}

/** Bekleyen geri dönüşler. Anlamını yitirmiş kayıtları (yarıda kalan değişim, kayıp eski dosya) düşürür. */
export async function listRollbacks(db: DbLike, files: RollbackFiles): Promise<RollbackEntry[]> {
  const out: RollbackEntry[] = [];
  for (const r of await records(db)) {
    const current = await cachePathOf(db, r.trackId);
    if (current === r.oldPath) {
      await forget(db, r.trackId);
      await removeUnused(db, files, r.newPath);
    } else if (files.size(r.oldPath) === null) {
      await forget(db, r.trackId);
    } else {
      out.push({ ...r, undoable: (current === r.newPath || current === null) && await identityMatches(db, r) });
    }
  }
  return out;
}

/** Eski dosyaya döner. Yeni dosya silinmez; sahipsiz kalır ve olağan temizlikte gider. */
export async function undoRollback(db: DbLike, files: RollbackFiles, trackId: string): Promise<UndoResult> {
  const r = await recordOf(db, trackId);
  if (!r) return "none";
  if (files.size(r.oldPath) !== r.oldBytes) return "missing";
  if (!await identityMatches(db, r)) return "changed";
  let changed = await db.execute(
    `UPDATE cache SET file_path = $1, bytes = $2, format = $3 WHERE track_id = $4 AND file_path = $5
      AND bytes = $6 AND format IS $7 AND downloaded = 1
      AND EXISTS (SELECT 1 FROM tracks WHERE id = $4 AND source = $8 AND source_id = $9
        AND title = $10 AND artist = $11 AND duration_ms = $12)`,
    [r.oldPath, r.oldBytes, r.oldFormat, trackId, r.newPath, r.newBytes, r.newFormat,
      r.source, r.sourceId, r.title, r.artist, r.durationMs]
  );
  if (changed.rowsAffected === 0) {
    // Yeni dosya dışarıdan silinince satır da düşer (`cachedPath`); indirme geri gelsin.
    changed = await db.execute(
      `INSERT INTO cache (track_id, file_path, bytes, format, last_played, downloaded)
       SELECT id, $1, $2, $3, $4, 1 FROM tracks WHERE id = $5
         AND source = $6 AND source_id = $7 AND title = $8 AND artist = $9 AND duration_ms = $10
       ON CONFLICT(track_id) DO NOTHING`,
      [r.oldPath, r.oldBytes, r.oldFormat, Date.now(), trackId,
        r.source, r.sourceId, r.title, r.artist, r.durationMs]
    );
  }
  if (changed.rowsAffected === 0 && ((await cachePathOf(db, trackId)) !== r.oldPath || !await identityMatches(db, r))) return "changed";
  await forget(db, trackId);
  return "undone";
}

/** Yeni dosya kalsın (ya da indirme kaldırıldı): kaydı düşür, eski kopyayı sil. */
export async function discardRollback(db: DbLike, files: RollbackFiles, trackId: string): Promise<void> {
  const r = await recordOf(db, trackId);
  if (!r) return;
  await forget(db, trackId);
  await removeUnused(db, files, r.oldPath);
}
