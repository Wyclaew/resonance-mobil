import assert from "node:assert/strict";
import test from "node:test";

import * as extractor from "./stubs/extractor.mjs";
import { median } from "../src/audio/gain.ts";
import { shouldResume } from "../src/audio/earlyEnd.ts";
import { canRecover, markPlaying, playingAgeMs } from "../src/audio/playingMark.ts";
import { resolveCached } from "../src/audio/urlCache.ts";
import { karmaLabel } from "../src/lib/fmt.ts";
import * as prefs from "../src/lib/playlistPrefs.ts";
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

// Synthetic metadata: screening and replacement never require a protected recording.
import { assessAudio, effectiveKbps, replacementAllowed } from "../src/lib/localAudioQualityPolicy.ts";
const fixture = {
  mime: "audio/mp4a-latm", durationMs: 100_000, bitrateKbps: 64, bytes: 800_000,
  sampleRate: 44100, channels: 2, title: "Synthetic Track", artist: "Fixture Artist",
};
const expected = { title: fixture.title, artist: fixture.artist, durationMs: fixture.durationMs };
test("audio screening is codec aware, unknown is not presumed low", () => {
  assert.equal(assessAudio(fixture), "low");
  assert.equal(assessAudio({...fixture, bitrateKbps: 112}), "borderline");
  assert.equal(assessAudio({...fixture, bitrateKbps: 128}), "acceptable");
  assert.equal(assessAudio({...fixture, channels: 1}), "unknown");
  assert.equal(assessAudio({...fixture, mime: "audio/opus", bitrateKbps: 60}), "low");
  assert.equal(assessAudio({...fixture, mime: "audio/opus", bitrateKbps: 80}), "borderline");
  assert.equal(assessAudio({...fixture, mime: "audio/opus", bitrateKbps: 100}), "acceptable");
  assert.equal(assessAudio({...fixture, mime: "audio/unknown"}), "unknown");
  assert.equal(effectiveKbps({...fixture, bitrateKbps: null}), 64);
  assert.equal(assessAudio({...fixture, bitrateKbps: null, bytes: 0}), "unknown");
  assert.equal(assessAudio({...fixture, bitrateKbps: null, bytes: 5_000_000}), "unknown");
});
test("only substantially stronger matching local metadata can replace low quality", () => {
  const better = {...fixture, bitrateKbps: 160, bytes: 2_000_000};
  assert.equal(replacementAllowed(expected, fixture, better), true);
  for (const invalid of [
    {...better, title: "Other"},
    {...better, artist: null},
    {...better, durationMs: 120_000},
    {...better, bitrateKbps: 64},
    {...better, bitrateKbps: null},
    {...better, channels: 1},
    {...better, sampleRate: 22050},
    {...better, mime: "audio/mpeg"},
  ]) assert.equal(replacementAllowed(expected, fixture, invalid), false);
});
