// Ses motorunun sıra yarışları: önden hazırlık, yükleme ve duraklatma üst üste gelince.
import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import * as extractor from "./stubs/extractor.mjs";
import { tp } from "./stubs/track-player.mjs";
import { setWantPlaying } from "../src/audio/intent.ts";
import * as engine from "../src/audio/player.ts";

const item = (n) => ({
  id: `youtube:${n}`, uid: n, source: "youtube", sourceId: n, title: n, artist: "A", durationMs: 200_000,
});
/** Adres çözümünü elle bitirmek için kapılar. */
const gates = new Map();
const slow = (id) => new Promise((resolve) => gates.set(id, resolve));
const release = (id) => gates.get(id)();
const settle = () => new Promise((r) => setTimeout(r, 30));
const ids = () => tp.queue.map((t) => t.id);

beforeEach(async () => {
  gates.clear();
  extractor.impl.resolve = async (id) => {
    if (id.startsWith("slow")) await slow(id);
    return { sourceId: id, title: id, streams: [{ url: `https://h/${id}` }] };
  };
  tp.log.length = 0;
});

test("geç çözülen eski sıradaki, yenisini ezmez", async () => {
  await engine.startItem(item("a1"));
  const old = engine.prepareUpcoming({ item: item("slow-old"), index: 1 });
  await engine.prepareUpcoming({ item: item("a2"), index: 2 });
  release("slow-old");
  await old;
  assert.deepEqual(ids(), ["a1", "a2"]);
  assert.equal(engine.preparedNext().uid, "a2");
});

test("\"sıradaki yok\" bekleyen hazırlığı da iptal eder", async () => {
  await engine.startItem(item("b1"));
  const pending = engine.prepareUpcoming({ item: item("slow-b2"), index: 1 });
  await engine.prepareUpcoming(null);
  release("slow-b2");
  await pending;
  assert.deepEqual(ids(), ["b1"]);
  assert.equal(engine.preparedNext(), null);
});

test("aynı anda gelen iki hazırlıktan yalnız sonuncusu kuyrukta kalır", async () => {
  await engine.startItem(item("c1"));
  await Promise.all([
    engine.prepareUpcoming({ item: item("c2"), index: 1 }),
    engine.prepareUpcoming({ item: item("c3"), index: 2 }),
  ]);
  assert.deepEqual(ids(), ["c1", "c3"]);
});

test("eski yüklemenin hatası ya da sonucu yenisini bozmaz", async () => {
  const first = engine.startItem(item("slow-d1"));
  await settle();
  assert.equal(await engine.startItem(item("d2")), true);
  release("slow-d1");
  assert.equal(await first, false);
  assert.deepEqual(ids(), ["d2"]);
});

test("yüklenirken duraklatılan parça çalmaya başlamaz", async () => {
  const loading = engine.startItem(item("slow-e1"));
  await settle();
  setWantPlaying(false);
  release("slow-e1");
  await loading;
  assert.deepEqual(tp.log, ["pause"]);
});

test("parça track-player'a kazancıyla verilir", async () => {
  await engine.startItem(item("f1"));
  assert.equal(typeof tp.queue[0].gain, "number");
  assert.ok(tp.queue[0].gain > 0 && tp.queue[0].gain <= 1);
});

test("sıradaki ağ yüzünden hazırlanamazsa yeniden denenir, bozuk parça denenmez", async () => {
  await engine.startItem(item("g1"));
  const failWith = (message) => (extractor.impl.resolve = async () => { throw new Error(message); });
  failWith("UnknownHostException: resolve host");
  assert.equal(await engine.prepareUpcoming({ item: item("g2"), index: 1 }), false);
  failWith("çözülemedi");
  assert.equal(await engine.prepareUpcoming({ item: item("g3"), index: 1 }), true);
});

test("uyanık kilidi: kısa istek uzun olanı kısaltmaz, hepsi bitince bırakılır", async () => {
  const { holdCpu, releaseCpu } = await import("../src/lib/cpuHold.ts");
  extractor.holds.length = 0;
  holdCpu("offline", 600_000);
  holdCpu("download", 300_000);
  assert.ok(extractor.holds.at(-1) > 590_000);
  releaseCpu("offline");
  assert.ok(extractor.holds.at(-1) > 290_000 && extractor.holds.at(-1) <= 300_000);
  releaseCpu("download");
  assert.equal(extractor.holds.at(-1), 0);
});

test("sıradaki değişince eskisi hemen çıkar; yenisi hazırlanamasa bile çalmaz", async () => {
  await engine.startItem(item("h1"));
  await engine.prepareUpcoming({ item: item("h2"), index: 1 });
  extractor.impl.resolve = async () => { throw new Error("UnknownHostException: resolve host"); };
  await engine.prepareUpcoming({ item: item("h3"), index: 1 });
  assert.deepEqual(ids(), ["h1"]);
  assert.equal(engine.preparedNext(), null);
});
