// Liste tarzının senkronlanan sütuna geçişi başka cihazda seçileni ezmemeli.
import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { cloud, raw } from "./stubs/styles.mjs";
import { getProfile, updateProfile } from "../src/lib/playlistProfile.ts";
import { loadPlaylistStyles, migrateLocalStyles, savePlaylistStyle } from "../src/lib/playlistStyleSync.ts";
import { useSettingsStore } from "../src/store/useSettingsStore.ts";

const phonk = { filters: [], styles: ["phonk"], isolate: true };
const metal = { filters: ["rock"], styles: ["metal"], isolate: false };
const row = (id) => raw.prepare("SELECT style_json, updated_at FROM playlists WHERE id = ?").get(id);
const saved = (id) => JSON.parse(row(id).style_json);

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
  updateProfile(id, { ...phonk, everyN: 3 });
  await migrateLocalStyles();
  assert.deepEqual(saved(id), phonk);
  assert.ok(row(id).updated_at > 1);
  assert.equal(cloud.pushes, 1);
  raw.prepare("UPDATE playlists SET style_json = NULL").run();
  await migrateLocalStyles();
  assert.equal(row(id).style_json, null);
});

test("bulutta seçilmiş tarz korunur, telefondaki onu ezmez", async () => {
  updateProfile(id, phonk);
  cloud.rows = [{ id, style_json: JSON.stringify(metal) }];
  await migrateLocalStyles();
  assert.deepEqual(saved(id), metal);
  assert.deepEqual(getProfile(id).styles, ["metal"]);
});

test("bulut okunamazsa ya da oturum yoksa hiçbir şey yazılmaz, sonra yeniden denenir", async () => {
  updateProfile(id, phonk);
  cloud.error = { message: "column playlists.style_json does not exist" };
  await assert.rejects(migrateLocalStyles());
  Object.assign(cloud, { error: null, user: null });
  await migrateLocalStyles();
  assert.equal(row(id).style_json, null);
  cloud.user = "u1";
  await migrateLocalStyles();
  assert.deepEqual(saved(id), phonk);
});

test("başka cihazdan gelen tarz yüklenir, cihaza özel alanlar kalır", async () => {
  updateProfile(id, { everyN: 4, artists: { a: 2 } });
  raw.prepare("UPDATE playlists SET style_json = ?").run(JSON.stringify(metal));
  await loadPlaylistStyles();
  const p = getProfile(id);
  assert.deepEqual([p.styles, p.isolate, p.everyN, p.artists], [["metal"], false, 4, { a: 2 }]);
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
