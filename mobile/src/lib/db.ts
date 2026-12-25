// MOBİL UYGULAMA — masaüstündeki `src/lib/db.ts`'in karşılığı.
// Aynı API'yi (getDb().select / .execute, isTauri) sunar; böylece masaüstünden
// KOPYALANAN dosyalar (recommender, sync/engine, prefs…) tek satır değişmeden
// çalışır. Bkz. scripts/sync-core.py.
import { Directory, File, Paths } from "expo-file-system";
import * as SQLite from "expo-sqlite";

import { MIGRATIONS } from "../db/migrations";
import { runMigrations } from "./dbMigrate";
import { DB_NAME, OLD_NAME, recoverInterruptedSwap, removeDbFile, swapIn, undoSwap, type DbFiles } from "./dbSwap";

/** Masaüstündeki tauri-plugin-sql `Database`'in kullandığımız yüzeyi. */
export interface DbLike {
  select<T = unknown>(query: string, bindValues?: unknown[]): Promise<T>;
  execute(
    query: string,
    bindValues?: unknown[]
  ): Promise<{ rowsAffected: number; lastInsertId?: number }>;
}

let dbPromise: Promise<DbLike> | null = null;

/**
 * ⚠️ Masaüstünde "Tauri içinde miyiz" sorusuydu; mobilde veritabanı HER ZAMAN
 * var. Adı kopyalanan dosyalar bunu çağırdığı için korunuyor.
 */
export function isTauri(): boolean {
  return true;
}

/**
 * `$1, $2` → SQLite adlandırılmış parametreleri. Masaüstü sorguları sqlx
 * biçimini kullanıyor ve aynı numarayı birden çok kez kullanabiliyor
 * (`VALUES ($1, $2, $3, $3, …)`) — sırayla eşleme bu yüzden YETMEZ.
 */
function named(bindValues?: unknown[]): Record<string, SQLite.SQLiteBindValue> {
  const out: Record<string, SQLite.SQLiteBindValue> = {};
  (bindValues ?? []).forEach((v, i) => {
    out[`$${i + 1}`] = (v ?? null) as SQLite.SQLiteBindValue;
  });
  return out;
}

let rawDb: SQLite.SQLiteDatabase | null = null;
/** Süren sorgular — dosya değişmeden önce bitmeleri beklenir. */
const pending = new Set<Promise<unknown>>();
let replacing = false;

/** Yedekten dönüş sürüyor mu? (çalma durumu bu arada yazılmaz — `presence.ts`) */
export const isDbReplacing = () => replacing;

/** expo-sqlite veritabanlarını belge dizinindeki SQLite/ klasöründe tutar. */
export function dbDir(): Directory {
  return new Directory(Paths.document, "SQLite");
}

export const dbFiles: DbFiles = {
  size: (name) => {
    const f = new File(dbDir(), name);
    return f.exists ? (f.size ?? 0) : null;
  },
  rename: (from, to) => new File(dbDir(), from).rename(to),
  remove: (name) => {
    const f = new File(dbDir(), name);
    if (f.exists) f.delete();
  },
};

async function open(): Promise<DbLike> {
  const db = await SQLite.openDatabaseAsync(DB_NAME);
  rawDb = db;
  // synchronous=NORMAL: WAL ile güvenli (çökmede son işlem kaybolabilir, veri bozulmaz);
  // sık küçük yazmalar (oy, geçmiş, ayar) her seferinde fsync beklemesin.
  await db.execAsync("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;");
  // Migration'lar masaüstünde Rust tarafında koşuyordu; mobilde burada.
  // ŞEMA BİREBİR AYNI OLMALI — senkron (docs/SYNC.md) buna dayanır.
  // `migrations.ts` masaüstünün `lib.rs`'inden ÜRETİLİR (scripts/gen-migrations.py).
  await runMigrations(db, MIGRATIONS, (m) => console.log(`[db] migration v${m.version} (${m.description}) uygulandı`));

  await installSyncGuards(db);

  const track = <T>(job: () => Promise<T>): Promise<T> => {
    // Kapanan bağlantı: eski tutamaçla yazan (ör. süren senkron) hata alsın;
    // yeni veritabanına yönlendirmek iki veriyi karıştırırdı.
    if (rawDb !== db) return Promise.reject(new Error("veritabanı yenilendi, işlem yarıda kesildi"));
    const p = job();
    pending.add(p);
    const done = () => void pending.delete(p);
    p.then(done, done);
    return p;
  };

  return {
    select<T>(query: string, bindValues?: unknown[]) {
      return track(() => db.getAllAsync(query, named(bindValues))) as Promise<T>;
    },
    async execute(query: string, bindValues?: unknown[]) {
      const res = await track(() => db.runAsync(query, named(bindValues)));
      return { rowsAffected: res.changes, lastInsertId: res.lastInsertRowId };
    },
  };
}

async function closeRaw(): Promise<void> {
  const raw = rawDb;
  rawDb = null;
  if (!raw) return;
  await Promise.allSettled([...pending]);
  // WAL ana dosyaya geçsin; geçmediyse `swapIn` değişimi reddeder.
  await raw.execAsync("PRAGMA wal_checkpoint(TRUNCATE)").catch(() => {});
  await raw.closeAsync();
}

/** Açma sözünü kurar; başarısız açılış önbellekte KALMAZ (sonraki çağrı yeniden dener). */
function hold(job: Promise<DbLike>): Promise<DbLike> {
  dbPromise = job;
  job.catch(() => {
    if (dbPromise === job) dbPromise = null;
  });
  return job;
}

export function getDb(): Promise<DbLike> {
  if (dbPromise) return dbPromise;
  return hold(
    (async () => {
      recoverInterruptedSwap(dbFiles);
      await closeRaw(); // yarıda kalmış açılıştan artan bağlantı
      return open();
    })()
  );
}

/**
 * Hazırlanmış adayı (`CANDIDATE_NAME`) canlı veritabanının yerine koyar —
 * yalnız yedekten GERİ YÜKLEME için. Bu sürede `getDb()` çağıranlar BEKLER
 * (eskiden boş ya da yarım dosya açabiliyorlardı). Aday açılamazsa eski dosya
 * geri gelir ve hata fırlar.
 */
export async function replaceDb(): Promise<void> {
  if (replacing) throw new Error("geri yükleme zaten sürüyor");
  replacing = true;
  const before = dbPromise;
  let failure: unknown = null;
  try {
    await hold(
      (async () => {
        await before?.catch(() => {});
        try {
          await closeRaw();
          swapIn(dbFiles);
          return await open();
        } catch (e) {
          failure = e ?? new Error("bilinmeyen hata");
          await closeRaw().catch(() => {});
          undoSwap(dbFiles);
          return open();
        }
      })()
    );
    if (failure) throw failure;
    removeDbFile(dbFiles, OLD_NAME);
  } finally {
    replacing = false;
  }
}

/**
 * ⚠️ MOBİLE ÖZEL DAYANIKLILIK (şemayı değiştirmez, yalnız tetikleyici ekler).
 *
 * ÖLÇÜLDÜ: senkron çekerken 54 `playlist_tracks` satırı "FOREIGN KEY
 * constraint failed" ile DÜŞTÜ. Sebep: bu üyeliklerin işaret ettiği parçalar
 * bulutta yok (masaüstünde var, hiç push edilmemiş). Satır düşünce üyelik
 * telefona hiç gelmiyor ve kayıp SESSİZ oluyor.
 *
 * Çözüm: eksik ebeveyn için yer tutucu bir `tracks` satırı aç (`updated_at=0`
 * → gerçek satır buluttan gelince ONU ezer, tersi olmaz). Yer tutucular
 * `repairTracks.ts` tarafından arka planda gerçek meta veriyle doldurulur.
 */
async function installSyncGuards(db: SQLite.SQLiteDatabase): Promise<void> {
  await db.execAsync(`
    CREATE TRIGGER IF NOT EXISTS pt_parent_track
    BEFORE INSERT ON playlist_tracks
    FOR EACH ROW WHEN NOT EXISTS (SELECT 1 FROM tracks WHERE id = NEW.track_id)
    BEGIN
      INSERT INTO tracks (id, source, source_id, title, artist, duration_ms, added_at, updated_at)
      VALUES (
        NEW.track_id,
        CASE WHEN instr(NEW.track_id, ':') > 0
             THEN substr(NEW.track_id, 1, instr(NEW.track_id, ':') - 1) ELSE 'youtube' END,
        CASE WHEN instr(NEW.track_id, ':') > 0
             THEN substr(NEW.track_id, instr(NEW.track_id, ':') + 1) ELSE NEW.track_id END,
        '', '', 0, CAST(strftime('%s','now') AS INTEGER) * 1000, 0
      );
    END;
  `);
}
