// Veritabanı güvenliği: migration, yedek denetimi, dosya değişimi.
// Gerçek SQLite (node:sqlite) ve gerçek dosyalarla koşar; expo taklit edilmez.
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { LATEST_VERSION, MIGRATIONS } from "../src/db/migrations.ts";
import { inspectBackup, runMigrations, schemaVersion, stampRestoredWins } from "../src/lib/dbMigrate.ts";
import { CANDIDATE_NAME, DB_NAME, OLD_NAME, recoverInterruptedSwap, swapIn, undoSwap } from "../src/lib/dbSwap.ts";

const wrap = (raw) => ({
  raw,
  execAsync: async (sql) => raw.exec(sql),
  getFirstAsync: async (sql) => raw.prepare(sql).get() ?? null,
});
const open = (file = ":memory:") => wrap(new DatabaseSync(file));

function tempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "resonance-db-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (n) => path.join(dir, n);
  const files = {
    size: (n) => (existsSync(at(n)) ? statSync(at(n)).size : null),
    rename: (a, b) => renameSync(at(a), at(b)),
    remove: (n) => rmSync(at(n), { force: true }),
  };
  return { at, files };
}

test("yarıda kalan migration şemayı da sürümü de geri alır, sonra yeniden koşar", async () => {
  const db = open();
  await runMigrations(db, MIGRATIONS.slice(0, 9));
  const broken = { ...MIGRATIONS[9], sql: `${MIGRATIONS[9].sql}; ALTER TABLE yok_boyle_tablo ADD COLUMN x;` };
  await assert.rejects(runMigrations(db, [...MIGRATIONS.slice(0, 9), broken]));
  assert.equal(await schemaVersion(db), 9);
  // Kısmi ALTER kalsaydı burada "duplicate column" ile patlardı.
  await runMigrations(db, MIGRATIONS);
  assert.equal(await schemaVersion(db), LATEST_VERSION);
});

test("yedek denetimi: sağlam geçer; bozuk, yabancı ve yeni sürüm reddedilir", async (t) => {
  const { at } = tempDir(t);
  const live = open(at("canli.db"));
  await live.execAsync("PRAGMA journal_mode = WAL");
  await runMigrations(live, MIGRATIONS);
  const insert = live.raw.prepare("INSERT INTO tracks (id, source, source_id, title, added_at) VALUES (?, 'youtube', ?, ?, 1)");
  for (let i = 0; i < 2000; i++) insert.run(`youtube:${i}`, String(i), `Parça ${i}`);
  await live.execAsync(`VACUUM INTO '${at("yedek.db")}'`);
  assert.equal(await inspectBackup(open(at("yedek.db")), LATEST_VERSION), null);
  assert.equal(await inspectBackup(open(at("yedek.db")), LATEST_VERSION - 1), "newer");

  const bytes = readFileSync(at("yedek.db"));
  bytes.fill(0x5a, 4096 * 3, 4096 * 12);
  writeFileSync(at("bozuk.db"), bytes);
  assert.equal(await inspectBackup(open(at("bozuk.db")), LATEST_VERSION), "damaged");
  writeFileSync(at("metin.db"), "bu bir veritabanı değil ".repeat(100));
  assert.equal(await inspectBackup(open(at("metin.db")), LATEST_VERSION), "damaged");
  assert.equal(await inspectBackup(open(), LATEST_VERSION), "damaged");
});

test("geri yüklenen kazansın: kullanıcı kayıtları damgalanır, yer tutucu parça ve cihaz ayarı dokunulmaz", async () => {
  const db = open();
  await runMigrations(db, MIGRATIONS);
  await db.execAsync(`
    INSERT INTO tracks (id, source, source_id, title, added_at, updated_at) VALUES ('youtube:a', 'youtube', 'a', '', 1, 0);
    INSERT INTO playlists (id, name, created_at, updated_at) VALUES ('p', 'Liste', 1, 5);
    INSERT INTO settings (key, value, updated_at) VALUES ('appearance.theme', 'dark', 5), ('playback.resumeState', '{}', 5), ('playlist.block.p.x', '1', 5);
  `);
  await stampRestoredWins(db, 1000, (k) => k === "appearance.theme" || k.startsWith("playlist.block."), []);
  const stamp = async (sql) => (await db.getFirstAsync(sql)).updated_at;
  assert.equal(await stamp("SELECT updated_at FROM playlists"), 1000);
  assert.equal(await stamp("SELECT updated_at FROM tracks"), 0);
  assert.equal(await stamp("SELECT updated_at FROM settings WHERE key = 'appearance.theme'"), 1000);
  assert.equal(await stamp("SELECT updated_at FROM settings WHERE key = 'playlist.block.p.x'"), 1000);
  assert.equal(await stamp("SELECT updated_at FROM settings WHERE key = 'playback.resumeState'"), 5);
});

test("dosya değişimi: yerleşir, geri alınır, yarıda kesilirse açılışta toparlanır", (t) => {
  const { at, files } = tempDir(t);
  const read = () => readFileSync(at(DB_NAME), "utf8");
  const setup = () => {
    writeFileSync(at(DB_NAME), "eski");
    writeFileSync(at(CANDIDATE_NAME), "yeni");
  };
  setup();
  swapIn(files);
  assert.equal(read(), "yeni");
  undoSwap(files);
  assert.equal(read(), "eski");

  // Boşalmamış WAL varken dokunma.
  setup();
  writeFileSync(at(`${DB_NAME}-wal`), "yazılmamış");
  assert.throws(() => swapIn(files));
  assert.equal(read(), "eski");
  rmSync(at(`${DB_NAME}-wal`));

  // Süreç iki yeniden adlandırmanın arasında öldü.
  setup();
  copyFileSync(at(DB_NAME), at(OLD_NAME));
  rmSync(at(DB_NAME));
  recoverInterruptedSwap(files);
  assert.equal(read(), "eski");

  // Aday yerleşti, yalnız temizlik kaldı.
  setup();
  swapIn(files);
  recoverInterruptedSwap(files);
  assert.equal(read(), "yeni");
  assert.equal(files.size(OLD_NAME), null);
});

test("geri yüklenen kazanırsa şarkılar bulutta sonradan silinmiş olsa da kalır", async () => {
  const db = open();
  await runMigrations(db, MIGRATIONS);
  db.raw.exec(`
    INSERT INTO playlists (id, name, created_at, updated_at) VALUES ('L', 'x', 1, 1);
    INSERT INTO tracks (id, source, source_id, title, artist, added_at) VALUES ('a','youtube','a','a','a',1), ('b','youtube','b','b','b',1), ('c','youtube','c','c','c',1);
    INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at, updated_at, deleted)
      VALUES ('L','a',0,30,30,0), ('L','b',1,20,20,0), ('L','c',2,10,40,1);
  `);
  const removedInCloudAt = 900;
  const gone = ["a", "c"].map((track_id) => ({ playlist_id: "L", track_id }));
  await stampRestoredWins(db, 1000, () => false, gone);
  const rows = db.raw.prepare("SELECT track_id, added_at, deleted FROM playlist_tracks ORDER BY added_at").all();
  const live = rows.filter((r) => !r.deleted);
  assert.ok(live.find((r) => r.track_id === "a").added_at > removedInCloudAt);
  // Silinmemiş şarkının eklenme tarihi (zevk hesabı, sıralama) bozulmaz.
  assert.equal(live.find((r) => r.track_id === "b").added_at, 20);
  assert.equal(rows.find((r) => r.track_id === "c").added_at, 10);
});

import { REPLACE_CACHE_SQL } from "../src/lib/localAudioQualityPolicy.ts";
test("local quality cache replacement is compare-and-swap, preserves identity/history", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE tracks(id TEXT PRIMARY KEY,title TEXT,artist TEXT,duration_ms INTEGER);
    CREATE TABLE cache(track_id TEXT PRIMARY KEY,file_path TEXT,bytes INTEGER,format TEXT,downloaded INTEGER,last_played INTEGER);
    CREATE TABLE play_history(track_id TEXT, ms_played INTEGER);
    INSERT INTO tracks VALUES('track','Synthetic','Fixture',100000);
    INSERT INTO cache VALUES('track','file:///old.m4a',800000,'M4A',1,44);
    INSERT INTO play_history VALUES('track',1000);`);
  const args = {$1:"file:///new.m4a",$2:2000000,$3:"audio/mp4a-latm",$4:"track",$5:"file:///stale.m4a",$6:800000,$7:"M4A",$8:"Synthetic",$9:"Fixture",$10:100000};
  const replace = db.prepare(REPLACE_CACHE_SQL);
  assert.equal(replace.run(args).changes, 0);
  assert.equal(db.prepare("SELECT file_path FROM cache").get().file_path, "file:///old.m4a");
  assert.equal(replace.run({...args,$5:"file:///old.m4a",$8:"Stale title"}).changes, 0);
  assert.equal(db.prepare("SELECT file_path FROM cache").get().file_path, "file:///old.m4a");
  assert.equal(replace.run({...args,$5:"file:///old.m4a"}).changes, 1);
  assert.equal(db.prepare("SELECT file_path FROM cache").get().file_path, "file:///new.m4a");
  assert.equal(db.prepare("SELECT last_played FROM cache").get().last_played, 44);
  assert.equal(db.prepare("SELECT ms_played FROM play_history WHERE track_id='track'").get().ms_played, 1000);
  assert.equal(replace.run({...args,$5:"file:///old.m4a"}).changes, 0);
  db.close();
});
