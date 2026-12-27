// Liste tarzının senkronlanan sütuna geçişi başka cihazda seçileni ezmemeli.
import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { cloud, raw } from "./stubs/styles.mjs";
import { buildPlaylistTaste, getPlaylistStyle } from "../src/lib/playlistProfile.ts";
import { loadPlaylistStyles, migrateLocalStyles, savePlaylistStyle } from "../src/lib/playlistStyleSync.ts";
import { listArtistNames } from "../src/lib/artistNames.ts";
import { offlineMix } from "../src/lib/offlineMix.ts";
import { loadListPrior, loadRecBlocks } from "../src/lib/recBlocks.ts";
import { migrateRecBlocks } from "../src/lib/recBlocksMigrate.ts";
import { useSettingsStore } from "../src/store/useSettingsStore.ts";

const phonk = { filters: [], styles: ["phonk"], isolate: true };
const metal = { filters: ["rock"], styles: ["metal"], isolate: false };
const row = (id) => raw.prepare("SELECT style_json, updated_at FROM playlists WHERE id = ?").get(id);
const saved = (id) => JSON.parse(row(id).style_json);

const legacy = (p) => localStorage.setItem(`resonance.plProfile.${id}`, JSON.stringify(p));

let n = 0;
let id;
beforeEach(() => {
  id = `L${++n}`;
  raw.exec("DELETE FROM playlists");
  raw.prepare("INSERT INTO playlists (id, name, created_at, updated_at) VALUES (?, 'x', 1, 1)").run(id);
  Object.assign(cloud, { rows: [], error: null, user: "u1", pushes: 0 });
  localStorage.removeItem("resonance.stylesMigrated");
});

test("telefondaki tarz bir kez sütuna taşınır; varsayılan tarz taşınmaz", async () => {
  legacy({ ...phonk, everyN: 3 });
  await migrateLocalStyles();
  assert.deepEqual(saved(id), phonk);
  assert.ok(row(id).updated_at > 1);
  assert.equal(cloud.pushes, 1);
  raw.prepare("UPDATE playlists SET style_json = NULL").run();
  await migrateLocalStyles();
  assert.equal(row(id).style_json, null);
});

test("bulutta seçilmiş tarz korunur, telefondaki onu ezmez", async () => {
  legacy(phonk);
  cloud.rows = [{ id, style_json: JSON.stringify(metal) }];
  await migrateLocalStyles();
  assert.deepEqual(saved(id), metal);
  assert.deepEqual(getPlaylistStyle(id).styles, ["metal"]);
});

test("bulut okunamazsa ya da oturum yoksa tarz telefonda geçerli ama buluta gitmeyecek biçimde durur", async () => {
  legacy(phonk);
  cloud.error = { message: "column playlists.style_json does not exist" };
  await assert.rejects(migrateLocalStyles());
  Object.assign(cloud, { error: null, user: null });
  await migrateLocalStyles();
  await loadPlaylistStyles();
  assert.deepEqual(getPlaylistStyle(id), phonk);
  assert.equal(row(id).updated_at, 1);
  assert.equal(cloud.pushes, 0);
  cloud.user = "u1";
  await migrateLocalStyles();
  assert.deepEqual(saved(id), phonk);
  assert.ok(row(id).updated_at > 1);
});

test("başka cihazdan gelen tarz telefonun eski tarzını ezer", async () => {
  legacy(phonk);
  await loadPlaylistStyles();
  raw.prepare("UPDATE playlists SET style_json = ?, updated_at = 9").run(JSON.stringify(metal));
  await migrateLocalStyles();
  assert.deepEqual([getPlaylistStyle(id), row(id).updated_at], [metal, 9]);
  await savePlaylistStyle(id, { styles: [], filters: [], isolate: true });
  assert.deepEqual(saved(id), { filters: [], styles: [], isolate: true });
});

test("masaüstünden gelen görünüm ayarı telefonun kendi ayarlarını bozmaz", async () => {
  const put = raw.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, 1)");
  put.run("appearance.look", "vinyl");
  put.run("appearance.accent", "#123456");
  await useSettingsStore.getState().load();
  const s = useSettingsStore.getState();
  assert.deepEqual([s.ready, s.look, s.accentColor, s.theme], [true, "vinyl", "#123456", "system"]);
});

test("telefondaki erteleme, engel ve sayaçlar bir kez ortak ayarlara taşınır", async () => {
  raw.exec("DELETE FROM settings");
  localStorage.removeItem("resonance.recBlocksMigrated");
  const now = Date.now();
  legacy({ artists: { kslv: 4, sıfır: 0 }, blockedCores: ["a.b", "kapalı", ""] });
  localStorage.setItem("resonance.snoozed", JSON.stringify({ uzun: now + 9e6, geçmiş: now - 1, "": now + 9e6 }));
  // Masaüstünde geri alınmış engel yeniden açılmamalı.
  raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, '0', 1)").run(`playlist.block.${id}.kapalı`);
  await migrateRecBlocks([id], now);
  const blocks = await loadRecBlocks(now);
  assert.deepEqual([...blocks.snoozed.keys()], ["uzun"]);
  assert.deepEqual([...blocks.byList.get(id)], ["a.b"]);
  assert.deepEqual((await loadListPrior(id)).artists, { kslv: 4 });
  // Sonradan kaldırılan işaret sonraki açılışta geri gelmez.
  raw.exec("DELETE FROM settings");
  await migrateRecBlocks([id], now);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM settings").get().n, 0);
});

test("eski sayaç liste zevkine zayıf önsel olarak girer", async () => {
  raw.exec("DELETE FROM settings");
  localStorage.removeItem("resonance.recBlocksMigrated");
  legacy({ artists: { kslv: 4 } });
  await migrateRecBlocks([id]);
  const taste = await buildPlaylistTaste(id);
  const score = taste.artists.get("kslv");
  assert.ok(score > 0 && score <= 4, String(score));
});

test("öğrenilen sanatçı ekranda okunur adıyla görünür", async () => {
  raw.prepare("INSERT OR REPLACE INTO tracks (id, source, source_id, title, artist, added_at) VALUES ('t1', 'local', 'u', 'Deneme', 'Işık Tonu 1', 1)").run();
  raw.prepare("INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at) VALUES (?, 't1', 0, 1)").run(id);
  const [key] = (await buildPlaylistTaste(id)).artists.keys();
  assert.equal((await listArtistNames(id)).get(key), "Işık Tonu 1");
});

test("çevrimdışı karışım: yalnız telefondaki şarkılar, sanatçı başına en çok iki, sevilmeyen yok", async (ctx) => {
  ctx.after(() => delete globalThis.__cached);
  const song = (i, artist, vote = 0) => {
    const t = { id: `mix${i}`, source: "youtube", sourceId: `mix${i}`, title: `Song ${"abcdef"[i].repeat(3)}`, artist, durationMs: 200_000 };
    raw.prepare("INSERT INTO tracks (id, source, source_id, title, artist, duration_ms, added_at) VALUES (?, 'youtube', ?, ?, ?, 200000, 1)")
      .run(t.id, t.id, t.title, artist);
    if (vote) raw.prepare("INSERT INTO votes (track_id, value, created_at, hour, dow) VALUES (?, ?, 1, 0, 0)").run(t.id, vote);
    return { ...t, bytes: 1, downloaded: 0 };
  };
  globalThis.__cached = [song(0, "Alpha"), song(1, "Alpha"), song(2, "Alpha"), song(3, "Beta"), song(4, "Delta", -1)];
  const mix = await offlineMix(10, 30);
  assert.equal(mix.filter((t) => t.artist === "Alpha").length, 2);
  assert.deepEqual([...new Set(mix.map((t) => t.artist))].sort(), ["Alpha", "Beta"]);
  assert.ok(mix.every((t) => t.reason.key === "rec.offline" && !("bytes" in t)));
});
