// Şema yükseltme ve yedek denetimi — SAF mantık (expo'ya bağlı değil, gerçek
// SQLite üzerinde `node --test` ile denenir: test/db.test.mjs).

/** expo-sqlite bağlantısının burada kullanılan yüzeyi. */
export interface RawDb {
  execAsync(sql: string): Promise<unknown>;
  getFirstAsync<T>(sql: string): Promise<T | null>;
}

export interface MigrationStep {
  version: number;
  description: string;
  sql: string;
}

export async function schemaVersion(db: RawDb): Promise<number> {
  return (await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version"))?.user_version ?? 0;
}

/**
 * Eksik migration'ları sırayla koşar.
 *
 * ⛔ BUG'DI: `user_version` transaction DIŞINDA yazılıyordu. Araya süreç ölümü
 * girerse şema değişmiş ama sürüm eski kalıyor, sonraki açılışta aynı
 * `ALTER TABLE` "duplicate column" ile patlıyor ve uygulama bir daha
 * AÇILMIYORDU. `user_version` dosya başlığında durur ve transaction'a dahildir
 * → şema ile sürüm ya birlikte yazılır ya hiç yazılmaz.
 */
export async function runMigrations(
  db: RawDb,
  steps: readonly MigrationStep[],
  onApplied?: (m: MigrationStep) => void
): Promise<void> {
  const from = await schemaVersion(db);
  for (const m of steps) {
    if (m.version <= from) continue;
    await db.execAsync("BEGIN IMMEDIATE");
    try {
      await db.execAsync(m.sql);
      // PRAGMA parametre almaz → sürüm doğrudan gömülür (m.version sayı).
      await db.execAsync(`PRAGMA user_version = ${m.version}`);
      await db.execAsync("COMMIT");
    } catch (e) {
      // SQLite bazı hatalarda (disk dolu) kendisi geri alır; asıl hatayı gizleme.
      await db.execAsync("ROLLBACK").catch(() => {});
      throw e;
    }
    onApplied?.(m);
  }
}

export type BackupProblem = "damaged" | "newer";

/** Geri yüklenecek dosya kullanılabilir mi? `null` = sağlam. */
export async function inspectBackup(db: RawDb, latestVersion: number): Promise<BackupProblem | null> {
  try {
    const check = await db.getFirstAsync<{ integrity_check: string }>("PRAGMA integrity_check");
    if (check?.integrity_check !== "ok") return "damaged";
    const version = await schemaVersion(db);
    if (version > latestVersion) return "newer";
    const tables = await db.getFirstAsync<{ n: number }>(
      `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('tracks', 'playlists', 'playlist_tracks', 'votes')`
    );
    // Sürüm 0 = boş ya da bize ait olmayan dosya: migration onu "geçerli" gösterirdi.
    return version < 1 || tables?.n !== 4 ? "damaged" : null;
  } catch {
    // "file is not a database" / "malformed" sorgunun kendisinde fırlar.
    return "damaged";
  }
}

export interface Membership {
  playlist_id: string;
  track_id: string;
}

/**
 * "Geri yüklenen kazansın": yedekteki kayıtlara `now` damgası vurur.
 *
 * NEDEN: senkron son-yazan-kazanır. Eski damgalı yedek geri yüklenince bulutta
 * daha yeni duran SİLME kayıtları ilk turda kazanır ve geri getirilen liste
 * hemen yeniden silinirdi.
 *
 * Liste üyeliğinde damga yetmez: motorun silme koruması (`engine.ts` keepRemoval) yalnız
 * `added_at`i silmeden sonra olan satırı yeniden ekleme sayar. Bu yüzden `removed` (bugün
 * listeden çıkarılmış duran üyelikler) yeniden eklenmiş sayılır, sıraları korunur.
 * ⛔ Hepsinin tarihi ilerletilmez: üyelik yaşı zevk hesabına ve "eklenme" sıralamasına giriyor.
 *
 * ⚠️ Yedekten SONRA eklenenler buluttan yine gelir (birleşir, silinmez).
 * Dokunulmayanlar: `tracks` (0 damgası yer tutucu demek), `play_history` ve
 * `recommendation_history` (silme kaydı yok, zaten birleşir), cihaz durumu.
 */
export async function stampRestoredWins(
  db: RawDb,
  now: number,
  isSynced: (key: string) => boolean,
  removed: Membership[]
): Promise<void> {
  const at = Math.trunc(now);
  // Anahtarı veriyle uzayan ayarlar da var ("bu listede önerme" gibi) → sabit liste yetmez.
  const row = await db.getFirstAsync<{ keys: string }>("SELECT json_group_array(key) AS keys FROM settings");
  const keys = (JSON.parse(row?.keys ?? "[]") as string[]).filter(isSynced).map((k) => `'${k.replace(/'/g, "''")}'`).join(", ");
  const gone = `'${JSON.stringify(removed.map((m) => [m.playlist_id, m.track_id])).replace(/'/g, "''")}'`;
  await db.execAsync(`
    BEGIN IMMEDIATE;
    UPDATE playlists SET updated_at = ${at};
    UPDATE playlist_tracks SET updated_at = ${at};
    UPDATE playlist_tracks SET added_at = ${at} + o.n
      FROM (SELECT rowid AS r, ROW_NUMBER() OVER (ORDER BY added_at, rowid) AS n
              FROM playlist_tracks
             WHERE deleted = 0
               AND (playlist_id, track_id) IN
                   (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(${gone}))) AS o
     WHERE playlist_tracks.rowid = o.r;
    UPDATE votes SET updated_at = ${at};
    UPDATE blocked_artists SET updated_at = ${at};
    UPDATE artist_prefs SET updated_at = ${at};
    UPDATE settings SET updated_at = ${at} WHERE key IN (${keys || "''"});
    COMMIT;
  `);
}
