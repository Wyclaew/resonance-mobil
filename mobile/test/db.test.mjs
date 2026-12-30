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

// ── İndirilen dosyayı değiştirme ve geri alma ───────────────────────────────
import {
  discardRollback, listRollbacks, referencedNames, swapWithRollback, undoRollback,
} from "../src/lib/qualityRollback.ts";

/** Gerçek şema + gerçek dosyalar; `reopen` uygulamanın yeniden açılmasıdır. */
async function library(t) {
  const { at } = tempDir(t);
  const OLD = at("old.m4a");
  const NEW = at("quality-1.m4a");
  let raw = new DatabaseSync(at("app.db"));
  await runMigrations(wrap(raw), MIGRATIONS);
  raw.exec("PRAGMA foreign_keys = ON");
  raw.exec(`INSERT INTO tracks (id, source, source_id, title, artist, duration_ms, added_at)
    VALUES ('t', 'youtube', 't', 'Synthetic', 'Fixture', 100000, 1), ('u', 'youtube', 'u', 'Other', 'Fixture', 1, 1)`);
  raw.prepare("INSERT INTO cache (track_id, file_path, bytes, format, last_played, downloaded) VALUES ('t', ?, 8, 'M4A', 44, 1)").run(OLD);
  writeFileSync(OLD, "old-old-");
  const bind = (v = []) => Object.fromEntries(v.map((x, i) => [`$${i + 1}`, x ?? null]));
  const lib = {
    OLD, NEW, at, failNext: null,
    db: {
      select: async (sql, v) => raw.prepare(sql).all(bind(v)),
      execute: async (sql, v) => {
        if (lib.failNext && sql.startsWith(lib.failNext)) {
          lib.failNext = null;
          throw new Error("bağlantı koptu");
        }
        return { rowsAffected: Number(raw.prepare(sql).run(bind(v)).changes) };
      },
    },
    files: {
      size: (p) => (existsSync(p) ? statSync(p).size : null),
      remove: (p) => rmSync(p),
    },
    reopen: () => {
      raw.close();
      raw = new DatabaseSync(at("app.db"));
      raw.exec("PRAGMA foreign_keys = ON");
    },
    exec: (sql) => raw.exec(sql),
    row: () => raw.prepare("SELECT file_path, bytes, format, last_played, downloaded FROM cache WHERE track_id = 't'").get(),
    record: {
      trackId: "t", source: "youtube", sourceId: "t", title: "Synthetic", artist: "Fixture", durationMs: 100000,
      oldPath: OLD, oldBytes: 8, oldFormat: "M4A", newPath: NEW, newBytes: 11, newFormat: "audio/mp4a-latm",
    },
    copy: async () => (writeFileSync(NEW, "new-new-new"), true),
  };
  lib.swap = (prepare = lib.copy, over = {}) => swapWithRollback(lib.db, lib.files, { ...lib.record, ...over }, prepare);
  lib.list = () => listRollbacks(lib.db, lib.files);
  t.after(() => raw.close());
  return lib;
}
const names = async (lib) => [...(await referencedNames(lib.db))].sort();

test("değişim yalnız dosya satırını günceller, eski dosya yeniden açılışta da korunur ve geri alınır", async (t) => {
  const lib = await library(t);
  assert.equal(await lib.swap(), true);
  assert.deepEqual({ ...lib.row() }, { file_path: lib.NEW, bytes: 11, format: "audio/mp4a-latm", last_played: 44, downloaded: 1 });
  assert.equal(await lib.swap(lib.copy, { newPath: lib.at("quality-2.m4a") }), false); // sonuçlanmadan ikinci değişim yok
  lib.reopen();
  assert.deepEqual(await names(lib), ["old.m4a", "quality-1.m4a"]); // temizlik ikisine de dokunmaz
  assert.equal((await lib.list())[0].undoable, true);
  assert.equal(await undoRollback(lib.db, lib.files, "t"), "undone");
  assert.deepEqual({ ...lib.row() }, { file_path: lib.OLD, bytes: 8, format: "M4A", last_played: 44, downloaded: 1 });
  assert.deepEqual(await names(lib), ["old.m4a"]); // yeni dosya artık olağan temizliğe açık
  assert.equal(existsSync(lib.NEW), true); // çalıcı tutuyor olabilir, hemen silinmez
  assert.equal(await undoRollback(lib.db, lib.files, "t"), "none");
});

test("satır bu arada değiştiyse ya da denetim geçmezse yeni dosya silinir, eskiye dokunulmaz", async (t) => {
  const lib = await library(t);
  const untouched = async () => {
    assert.equal(lib.row().file_path, lib.OLD);
    assert.equal(readFileSync(lib.OLD, "utf8"), "old-old-");
    assert.equal(existsSync(lib.NEW), false);
    assert.deepEqual(await lib.list(), []);
  };
  assert.equal(await lib.swap(async () => (await lib.copy(), false)), false);
  await untouched();
  await assert.rejects(lib.swap(async () => { await lib.copy(); throw new Error("disk dolu"); }), /disk dolu/);
  await untouched();
  assert.equal(await lib.swap(lib.copy, { title: "Bayat başlık" }), false);
  await untouched();
  // Kopyalanırken indirme satırı değiştirdi: onun yazdığı kalır.
  assert.equal(await lib.swap(async () => (lib.exec("UPDATE cache SET bytes = 9 WHERE track_id = 't'"), lib.copy())), false);
  assert.equal(lib.row().bytes, 9);
  await untouched();
});

test("yarıda ölen değişim: yazılmadıysa yeni dosya, yazıldıysa eski dosya güvendedir", async (t) => {
  const lib = await library(t);
  lib.failNext = "UPDATE cache";
  await assert.rejects(lib.swap(), /bağlantı koptu/);
  assert.equal(existsSync(lib.NEW), true); // sonuç belirsizken ikisi de durur
  assert.deepEqual(await names(lib), ["old.m4a", "quality-1.m4a"]);
  lib.reopen();
  assert.deepEqual(await lib.list(), []); // satır hâlâ eskide: değişim hiç olmamış
  assert.equal(existsSync(lib.NEW), false);
  assert.equal(existsSync(lib.OLD), true);

  // Geri alma satırı yazıp kaydı silemeden öldü: ikinci deneme aynı sonuca varır.
  await lib.swap();
  lib.failNext = "DELETE FROM settings";
  await assert.rejects(undoRollback(lib.db, lib.files, "t"));
  assert.equal(await undoRollback(lib.db, lib.files, "t"), "undone");
  assert.equal(lib.row().file_path, lib.OLD);
});

test("geri alma: eski dosya kayıp, şarkı yeniden inmiş, satır düşmüş ya da şarkı silinmiş", async (t) => {
  const lib = await library(t);
  await lib.swap();
  // Yeniden indi: indirilen dosya ezilmez, eski kopya kullanıcı silene dek durur.
  lib.exec("UPDATE cache SET file_path = '/audio/again.webm' WHERE track_id = 't'");
  assert.equal((await lib.list())[0].undoable, false);
  assert.equal(await undoRollback(lib.db, lib.files, "t"), "changed");
  assert.equal(lib.row().file_path, "/audio/again.webm");
  assert.ok((await names(lib)).includes("old.m4a"));
  // Yeni dosya dışarıdan silinince satır da düşer: geri alma indirmeyi geri getirir.
  lib.exec("DELETE FROM cache");
  assert.equal(await undoRollback(lib.db, lib.files, "t"), "undone");
  assert.equal(lib.row().file_path, lib.OLD);
  assert.equal(lib.row().downloaded, 1);
  // Şarkı tamamen silindi: satır uydurulmaz.
  rmSync(lib.NEW);
  await lib.swap();
  lib.exec("DELETE FROM tracks WHERE id = 't'");
  assert.equal(await undoRollback(lib.db, lib.files, "t"), "changed");
  assert.equal(lib.row(), undefined);
});

test("same track id after relink cannot accept a stale replacement or undo", async (t) => {
  const lib = await library(t);
  assert.equal(await lib.swap(async () => {
    await lib.copy();
    lib.exec("UPDATE tracks SET source_id = 'new-source' WHERE id = 't'");
    return true;
  }), false);
  assert.equal(lib.row().file_path, lib.OLD);
  assert.equal(await lib.swap(lib.copy, { sourceId: "new-source" }), true);
  lib.exec("UPDATE tracks SET source_id = 'third-source' WHERE id = 't'");
  assert.equal((await lib.list())[0].undoable, false);
  assert.equal(await undoRollback(lib.db, lib.files, "t"), "changed");
  assert.equal(lib.row().file_path, lib.NEW);
  lib.exec("DELETE FROM cache");
  assert.equal(await undoRollback(lib.db, lib.files, "t"), "changed");
  assert.equal(lib.row(), undefined);
  assert.equal(existsSync(lib.OLD), true);
});

test("eski dosya kaybolduysa geri alınmaz, çalışan dosya yerinde kalır", async (t) => {
  const lib = await library(t);
  await lib.swap();
  writeFileSync(lib.OLD, "yarım");
  assert.equal(await undoRollback(lib.db, lib.files, "t"), "missing");
  rmSync(lib.OLD);
  assert.equal(await undoRollback(lib.db, lib.files, "t"), "missing");
  assert.equal(lib.row().file_path, lib.NEW);
  assert.deepEqual(await lib.list(), []);
  assert.deepEqual(await names(lib), ["quality-1.m4a"]);
});

test("yeni dosya onaylanınca eski silinir; başka şarkı kullanıyorsa silinmez", async (t) => {
  const lib = await library(t);
  await lib.swap();
  lib.exec(`INSERT INTO cache (track_id, file_path, bytes, downloaded) VALUES ('u', '${lib.OLD}', 8, 1)`);
  await discardRollback(lib.db, lib.files, "t");
  assert.equal(existsSync(lib.OLD), true);
  assert.deepEqual(await lib.list(), []);

  const other = await library(t);
  await other.swap();
  await discardRollback(other.db, other.files, "t");
  assert.equal(existsSync(other.OLD), false);
  assert.equal(other.row().file_path, other.NEW);
  assert.equal(existsSync(other.NEW), true);
});
