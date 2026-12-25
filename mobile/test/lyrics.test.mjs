// Söz seçimi masaüstünün Rust sürümüyle aynı kararı vermeli.
import assert from "node:assert/strict";
import test from "node:test";

import { cleanTitle, pickLyrics } from "../src/lib/lyricsPick.ts";
import { invoke } from "../src/lib/tauriShim.ts";

const synced = (duration, name) => ({ duration, syncedLyrics: `[00:01.00] ${name}`, plainLyrics: name });

test("başlık temizliği", () => {
  assert.equal(cleanTitle("Artist - Song (Official Video) [HD]", "Artist"), "Song");
  assert.equal(cleanTitle("Song feat. Other", "Artist"), "Song");
  assert.equal(cleanTitle("Song", "Artist"), "Song");
});

test("süresi çalan parçaya en yakın zamanlı söz seçilir", () => {
  const items = [synced(300, "uzun"), synced(181, "doğru"), { duration: 180, plainLyrics: "düz" }];
  const got = pickLyrics(items, 180_000);
  assert.equal(got.plain, "doğru");
  assert.equal(got.lyrics_ms, 181_000);
  assert.equal(pickLyrics(items, 0).plain, "uzun");
  assert.deepEqual(pickLyrics([{ duration: 5, plainLyrics: "düz", syncedLyrics: " " }], 180_000), {
    synced: null, plain: "düz", lyrics_ms: 0,
  });
});

test("ağ hatası ve 5xx fırlatılır; \"söz yok\" sayılmaz", async (ctx) => {
  const args = { artist: "A", title: "T", durationMs: 1000 };
  let calls = 0;
  ctx.mock.method(globalThis, "fetch", async () => (calls++, new Response("", { status: 520 })));
  await assert.rejects(invoke("get_lyrics", args), /520/);
  assert.equal(calls, 2);
  ctx.mock.method(globalThis, "fetch", async () => { throw new TypeError("Network request failed"); });
  await assert.rejects(invoke("get_lyrics", args), /Network/);
  ctx.mock.method(globalThis, "fetch", async () => new Response("[]"));
  assert.deepEqual(await invoke("get_lyrics", args), { synced: null, plain: null, lyrics_ms: 0 });
});
