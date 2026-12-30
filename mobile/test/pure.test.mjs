import assert from "node:assert/strict";
import test from "node:test";

import * as extractor from "./stubs/extractor.mjs";
import { median } from "../src/audio/gain.ts";
import { shouldResume } from "../src/audio/earlyEnd.ts";
import { canRecover, markPlaying, playingAgeMs } from "../src/audio/playingMark.ts";
import { resolveCached } from "../src/audio/urlCache.ts";
import { karmaLabel } from "../src/lib/fmt.ts";
import * as prefs from "../src/lib/playlistPrefs.ts";
import { BOOST_STEPS, boostGain, getMobileSettings, parseBoost } from "../src/lib/mobileSettings.ts";
import { isNewer } from "../src/lib/updater.ts";
import { versionScore } from "../src/lib/versionMatch.ts";

const T = (title, artist, seconds = 244) => ({
  id: "youtube:x", source: "youtube", sourceId: "x", title, artist, durationMs: seconds * 1000,
});

test("\"Midnight City\" asla \"Outro\"ya ya da değiştirilmiş kayda bağlanmaz", () => {
  const original = T("Midnight City", "M83");
  assert.equal(versionScore(original, T("Outro", "M83", 248)), null);
  assert.equal(versionScore(original, T("Midnight City (slowed + reverb)", "M83", 250)), null);
  assert.equal(versionScore(original, T("Midnight City (Live)", "M83")), null);
  assert.ok(versionScore(original, T("M83 'Midnight City' Official video", "M83")) > 0);
});

test("sürüm karşılaştırması sayısaldır", () => {
  assert.ok(isNewer("1.0.10", "1.0.9"));
  assert.ok(!isNewer("1.0.6", "1.0.6"));
  assert.ok(!isNewer("1.0.9", "1.0.10"));
});

test("ses adresi bitişinden 20 dk önce eskir, eşzamanlı istek paylaşılır", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const expire = 1_800_000_000 + 3600;
  extractor.impl.resolve = async (id) => ({ sourceId: id, streams: [{ url: `https://h/v?a=1&expire=${expire}` }] });
  await Promise.all([resolveCached("a"), resolveCached("a")]);
  assert.equal(extractor.calls.length, 1);
  t.mock.timers.tick(39 * 60_000);
  await resolveCached("a");
  assert.equal(extractor.calls.length, 1);
  t.mock.timers.tick(2 * 60_000);
  await resolveCached("a");
  assert.equal(extractor.calls.length, 2);
});

test("liste tercihi yazılınca eski kaydın alanları korunur", () => {
  localStorage.setItem("resonance.plProfile.L", JSON.stringify({ styles: ["phonk"], artists: { kslv: 5 }, everyN: 4 }));
  prefs.updatePlaylistPrefs("L", { sort: "karma" });
  const p = prefs.getPlaylistPrefs("L");
  assert.deepEqual([p.everyN, p.sort], [4, "karma"]);
  assert.deepEqual(prefs.readStoredProfile("L").artists, { kslv: 5 });
});

test("karma ham ondalık göstermez", () => {
  assert.equal(karmaLabel(1.4123123), "+1");
});

test("erken biten kaynak yeniden bağlanır, gerçek bitiş bağlanmaz, döngü sınırlıdır", () => {
  assert.equal(shouldResume("a", 198, 200), false);
  assert.equal(shouldResume("a", 40, 0), false);
  assert.deepEqual([1, 2, 3, 4].map(() => shouldResume("b", 40, 200)), [true, true, true, false]);
});

test("ölçülmemiş parçanın kazancı ortancadan gelir", () => {
  assert.equal(median([]), null);
  assert.equal(median([0.9, 0.2, 0.5]), 0.5);
  assert.equal(median([0.2, 0.4]).toFixed(2), "0.30");
});

test("yarıda kesilen müzik yalnız az önce çalıyorduysa ve döngüye girmeden sürer", () => {
  markPlaying(true);
  assert.ok(playingAgeMs() < 1000);
  markPlaying(false); // kullanıcı duraklattı
  assert.equal(playingAgeMs(), null);

  const min = 60_000;
  assert.equal(canRecover(10_000, Infinity), true);
  assert.equal(canRecover(3 * 60 * min, Infinity), false); // saatler sonra ses açılmaz
  assert.equal(canRecover(10_000, 0.5 * min), false); // art arda ölüyor
});

test("ses yükseltici: varsayılan ve bozuk kayıt kapalı, üst sınır +6 dB", () => {
  assert.equal(getMobileSettings().volumeBoostDb, 0);
  for (const raw of [undefined, "", "1", "-6", "60", "NaN", "3.0"]) assert.equal(parseBoost(raw), 0);
  for (const db of BOOST_STEPS) assert.equal(parseBoost(String(db)), db);
  assert.equal(boostGain(0), 1); // yerel taraf tam 1'i "kapalı" sayar
  assert.ok(BOOST_STEPS.every((db) => boostGain(db) <= 2));
});
