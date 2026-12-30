import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { boot } from "./stubs/boot.mjs";
import { eng } from "./stubs/engine.mjs";
import { headset } from "./stubs/extractor.mjs";
import { plays } from "./stubs/history.mjs";
import { tp } from "./stubs/track-player.mjs";
import { DISCOVERY_ID, onAdvancedTo, prewarmDiscovery, usePlayerStore as S } from "../src/store/usePlayerStore.ts";
import { noteHeard } from "../src/audio/heardAt.ts";
import { setWantPlaying, wantsPlayback } from "../src/audio/intent.ts";
import { recoverPlayback } from "../src/audio/recover.ts";
import { useSettingsStore } from "../src/store/useSettingsStore.ts";
import { useToastStore } from "../src/store/useToastStore.ts";
import { decideNext } from "../src/store/queueLogic.ts";

const tracks = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: `t${i}`, source: "youtube", sourceId: `s${i}`, title: `T${i}`, artist: `A${i}`, durationMs: 200_000,
  }));

beforeEach(() => {
  useSettingsStore.setState({ prefetchEnabled: false }); // gerçek zamanlayıcısı taklit saatle karışmasın
  eng.started.length = 0;
  plays.length = 0;
  Object.assign(eng, { fail: null, loaded: null, onAdopt: null, errorText: null, silenced: false });
  tp.position = 0;
  S.setState({
    queue: [], current: null, index: -1, shuffleMode: "off", repeat: "off",
    radioActive: false, radioPlaylistId: null, savedDiscovery: null,
  });
});

test("karışık her şarkıyı tam bir kez çalar", async () => {
  const list = tracks(20);
  await S.getState().playNow(list[3], list, "L");
  S.getState().cycleShuffle();
  for (let i = 0; i < 19; i++) await S.getState().next("ended");
  assert.equal(new Set(eng.started).size, 20);
  assert.equal(eng.started.length, 20);
});

test("önden hazırlanan parça ile \"sonraki\" aynıdır", async () => {
  const list = tracks(5);
  await S.getState().playNow(list[0], list);
  const prepared = eng.prepared.id;
  await S.getState().next();
  assert.equal(S.getState().current.id, prepared);
});

test("\"sonraki\" dinlemeyi yazar, kısa gezinme yazmaz", async () => {
  const list = tracks(4);
  await S.getState().playNow(list[0], list);
  tp.position = 50;
  await S.getState().next();
  assert.equal(plays[0].ms, 50_000);
  tp.position = 4;
  await S.getState().jumpTo(3);
  assert.equal(plays.length, 1);
});

test("yalıtılmış liste dinlemesi genel zevke \"filter\" bağlamıyla gider", async () => {
  const list = tracks(2);
  await S.getState().playNow(list[0], list, "L");
  tp.position = 60;
  await S.getState().next();
  assert.equal(plays[0].context, "filter");
});

test("dinlemenin kaynağı yazılır: gerçek liste, akıllı liste, Haftalık Keşif, öneri", async () => {
  const listen = async (playlistId, extra = {}) => {
    tp.position = 0;
    const list = tracks(2).map((t) => ({ ...t, ...extra }));
    await S.getState().playNow(list[0], list, playlistId);
    plays.length = 0; // önceki şarkıdan çıkış da yazılır
    if (extra.seedArtist) S.setState((s) => ({ current: { ...s.current, isRecommendation: true } }));
    tp.position = 60;
    await S.getState().next();
    const { context, playlistId: listId, isRec, seedArtist } = plays[0];
    return [context, listId, isRec, seedArtist];
  };
  assert.deepEqual(await listen("L"), ["filter", "L", false, undefined]);
  assert.deepEqual(await listen("smart:night"), ["list", null, false, undefined]);
  assert.deepEqual(await listen("artist:A0"), ["list", null, false, undefined]);
  assert.deepEqual(await listen("smart:discoverWeek"), [null, null, true, undefined]);
  assert.deepEqual(await listen("L", { seedArtist: "Kaynak" }), ["filter", "L", true, "Kaynak"]);
  assert.deepEqual(await listen(undefined), [null, null, false, undefined]);
});

test("liste açmak Keşfet'i kenara koyar", async () => {
  const list = tracks(6);
  S.setState({
    queue: list.map((t, i) => ({ ...t, uid: `u${i}` })), current: { ...list[2], uid: "u2" }, index: 2,
    radioActive: true, radioPlaylistId: DISCOVERY_ID,
  });
  eng.loaded = "u2";
  tp.position = 33;
  await S.getState().playNow(list[0], list, "L");
  const saved = S.getState().savedDiscovery;
  assert.equal(saved.index, 2);
  assert.equal(saved.positionMs, 33_000);
});

test("çalınamayan parça atlanır, müzik sürer", async () => {
  const list = tracks(4);
  eng.fail = (item) => item.id === "t1";
  await S.getState().playNow(list[0], list);
  await S.getState().next();
  assert.equal(S.getState().current.id, "t2");
});

test("geçiş işlenirken başka şarkı açılırsa eski geçiş durumu ezmez", async () => {
  const list = tracks(4);
  await S.getState().playNow(list[0], list);
  const next = S.getState().queue[1];
  eng.prepared = null;
  eng.onAdopt = () => {
    eng.onAdopt = null;
    S.setState({ index: 3, current: S.getState().queue[3], loading: true });
  };
  await onAdvancedTo(next.uid, { positionMs: 200_000, durationMs: 200_000 });
  assert.equal(S.getState().current.id, "t3");
  assert.equal(S.getState().loading, true);
  assert.equal(eng.prepared, null);
});

test("kuyruk sonu kararı", () => {
  const end = { length: 3, index: 2, repeat: "off", radioActive: false, behavior: "stop", recsAllowed: true };
  assert.deepEqual(decideNext({ ...end, index: 1 }), { index: 2 });
  assert.equal(decideNext(end), "stop");
  assert.equal(decideNext({ ...end, repeat: "all", radioActive: true }), "wrap");
  assert.equal(decideNext({ ...end, radioActive: true }), "refill");
  assert.equal(decideNext({ ...end, behavior: "recommend" }), "refill");
  assert.equal(decideNext({ ...end, behavior: "recommend", recsAllowed: false }), "stop");
  assert.deepEqual(decideNext({ ...end, behavior: "repeat" }), { index: 0 });
});

test("çevrimdışı yüklenemeyen parçada eski ses susar; beklerken duraklatılırsa kendiliğinden başlamaz", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const list = tracks(3);
  await S.getState().playNow(list[0], list);
  Object.assign(eng, { fail: () => true, errorText: "UnknownHostException: resolve host" });
  await S.getState().next();
  assert.equal(S.getState().current.id, "t1");
  assert.equal(eng.silenced, true);
  assert.equal(S.getState().loading, false);
  // Bağlantı geldi ama kullanıcı bu arada duraklattı.
  eng.fail = null;
  setWantPlaying(false);
  const before = eng.started.length;
  ctx.mock.timers.tick(20_000);
  ctx.mock.timers.tick(10);
  await new Promise((r) => setImmediate(r));
  assert.equal(eng.started.length, before);
});

test("çevrimdışı bekleyen parça bağlantı gelince sürer", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const list = tracks(3);
  await S.getState().playNow(list[0], list);
  Object.assign(eng, { fail: () => true, errorText: "UnknownHostException: resolve host" });
  await S.getState().next();
  eng.fail = null;
  ctx.mock.timers.tick(20_000);
  ctx.mock.timers.tick(10);
  await new Promise((r) => setImmediate(r));
  assert.equal(eng.started.at(-1), "t1");
});

test("yüklenmeden geçilen şarkıya önceki şarkının süresi yazılmaz", async () => {
  const list = tracks(5);
  await S.getState().playNow(list[0], list);
  tp.position = 90;
  plays.length = 0;
  // Kullanıcı 2'ye dokundu ama ses hâlâ 0'da; hemen ardından 4'e dokunuyor.
  S.setState((s) => ({ index: 2, current: s.queue[2] }));
  await S.getState().jumpTo(4);
  assert.equal(plays.length, 0);
});

test("yeni Keşfet partisi çalan şarkının dinlemesini yazar", async () => {
  const list = tracks(3);
  await S.getState().playNow(list[0], list);
  tp.position = 70;
  plays.length = 0;
  globalThis.__recs = tracks(8).slice(5).map((t) => ({ ...t, seedArtist: "K", reason: "r" }));
  await S.getState().startDiscovery({ force: true });
  delete globalThis.__recs;
  assert.equal(plays[0]?.ms, 70_000);
  assert.equal(S.getState().radioPlaylistId, DISCOVERY_ID);
});

test("bağlantı kopunca şarkı bırakılmaz, aynı saniyeden beklenir", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const list = tracks(3);
  await S.getState().playNow(list[0], list);
  Object.assign(eng, { fail: () => true, errorText: "UnknownHostException: resolve host" });
  await S.getState().reconnect(120_000);
  assert.equal(S.getState().current.id, "t0");
  assert.equal(S.getState().pendingStartMs, 120_000);
  eng.fail = null;
  ctx.mock.timers.tick(20_000);
  ctx.mock.timers.tick(10);
  await new Promise((r) => setImmediate(r));
  assert.equal(eng.started.at(-1), "t0");
  assert.equal(eng.startMs, 120_000);
});

test("sıradaki hazırlanamazsa şarkı bitmeden yeniden denenir", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const list = tracks(3);
  let ok = false;
  Object.assign(eng, { prepareOk: () => ok, prepareCalls: 0 });
  ctx.after(() => (eng.prepareOk = null));
  await S.getState().playNow(list[0], list);
  await Promise.resolve();
  assert.equal(eng.prepareCalls, 1);
  ok = true;
  ctx.mock.timers.tick(4000);
  await Promise.resolve();
  assert.equal(eng.prepareCalls, 2);
  ctx.mock.timers.tick(60_000);
  assert.equal(eng.prepareCalls, 2);
});

test("çevrimdışıyken uzun listede ilerideki indirilmiş şarkı bulunur", async (ctx) => {
  const list = tracks(40);
  globalThis.__downloaded = new Set(["t30"]);
  ctx.after(() => delete globalThis.__downloaded);
  Object.assign(eng, { fail: (i) => i.id !== "t30", errorText: "UnknownHostException: resolve host" });
  await S.getState().playNow(list[0], list);
  assert.equal(S.getState().current.id, "t30");
});

/** Elle açılan kapı: araya kullanıcı eylemi sokmak için. */
const gate = (ctx, name) => {
  let open;
  globalThis[name] = new Promise((r) => (open = r));
  ctx.after(() => delete globalThis[name]);
  return open;
};
const settle = () => new Promise((r) => setTimeout(r, 20));

test("kuyruk sonunda öneri beklerken duraklatılırsa müzik kendiliğinden başlamaz", async (ctx) => {
  const open = gate(ctx, "__recGate");
  globalThis.__recs = tracks(8).slice(5).map((t) => ({ ...t, seedArtist: "K", reason: "r" }));
  ctx.after(() => delete globalThis.__recs);
  const list = tracks(1);
  await S.getState().playNow(list[0], list);
  const ended = S.getState().next("ended");
  await settle();
  setWantPlaying(false);
  const before = eng.started.length;
  open();
  await ended;
  await settle();
  assert.equal(eng.started.length, before);
  assert.equal(S.getState().loading, false);
  assert.ok(S.getState().queue.length > 1, "öneriler yine de kuyruğa girer");
});

test("eski şarkının ağ hatası, sonra seçilen şarkıyı bozmaz", async (ctx) => {
  const list = tracks(4);
  await S.getState().playNow(list[0], list);
  const open = gate(ctx, "__netGate");
  Object.assign(eng, { fail: (i) => i.id === "t1", errorText: "UnknownHostException: resolve host" });
  const failing = S.getState().next();
  await settle();
  eng.silenced = false;
  await S.getState().jumpTo(3);
  open();
  await failing;
  assert.equal(S.getState().current.id, "t3");
  assert.equal(eng.loaded, S.getState().current.uid);
  assert.equal(eng.silenced, false);
});

test("karışık liste başa sararken hazırlanan şarkı yeni sıranın ikincisidir", async () => {
  const list = tracks(12);
  await S.getState().playNow(list[0], list);
  S.setState({ shuffleMode: "shuffle", repeat: "all" });
  await S.getState().jumpTo(11);
  const { queue, index } = S.getState();
  assert.equal(eng.prepared.id, queue[index + 1].id);
});

test("öneri beklerken kuyruktan şarkı seçilirse besleme bitince atlanmaz", async (ctx) => {
  const open = gate(ctx, "__recGate");
  globalThis.__recs = tracks(8).slice(5).map((t) => ({ ...t, seedArtist: "K", reason: "r" }));
  ctx.after(() => delete globalThis.__recs);
  const list = tracks(3);
  await S.getState().playNow(list[2], list);
  const ended = S.getState().next("ended");
  await settle();
  await S.getState().jumpTo(0);
  open();
  await ended;
  await settle();
  assert.equal(S.getState().current.id, "t0");
  assert.equal(eng.started.at(-1), "t0");
});

test("önden indirme: sıradaki hemen, sonraki üçü şarkıda durulunca", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const flush = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
  const calls = (globalThis.__prefetched = []);
  useSettingsStore.setState({ prefetchEnabled: true });
  ctx.after(() => delete globalThis.__prefetched);
  const list = tracks(10);
  await S.getState().playNow(list[0], list);
  await flush();
  assert.deepEqual(calls.at(-1), ["t1"]);
  await S.getState().next(); // hızlı geçiş: ilk şarkının beklemesi iptal olur
  await flush();
  ctx.mock.timers.tick(15_000);
  await flush();
  assert.deepEqual(calls, [["t1"], ["t2"], ["t2", "t3", "t4", "t5"]]);
});

const recs = (prefix, n = 4) =>
  tracks(n).map((t, i) => ({ ...t, id: `${prefix}${i}`, sourceId: `${prefix}${i}`, title: `${prefix} ${i}`, seedArtist: prefix, recSource: "youtube" }));
const ids = () => S.getState().queue.map((i) => i.id);
async function discover(ctx, prefix = "a") {
  globalThis.__recs = recs(prefix);
  ctx.after(() => { delete globalThis.__recs; delete globalThis.__recGate; useToastStore.setState({ toasts: [] }); });
  await S.getState().startDiscovery({ force: true });
}

test("Keşfet hazırlanırken seçilen şarkı ezilmez", async (ctx) => {
  let open;
  globalThis.__recGate = new Promise((r) => (open = r));
  const starting = discover(ctx);
  const list = tracks(3);
  await S.getState().playNow(list[1], list);
  open();
  await starting;
  assert.equal(S.getState().current.id, "t1");
  assert.deepEqual(ids(), ["t0", "t1", "t2"]);
});

test("başka tarz: çalan sürer, sıradakiler değişir, geri alınır", async (ctx) => {
  await discover(ctx);
  const old = ids();
  const playing = S.getState().current.uid;
  const loads = eng.started.length;
  globalThis.__recs = recs("b");
  await S.getState().rerollDiscovery();
  assert.equal(S.getState().current.uid, playing);
  assert.equal(eng.started.length, loads);
  assert.equal(ids()[0], old[0]);
  assert.ok(ids().slice(1).every((id) => id.startsWith("b")));
  useToastStore.getState().toasts.at(-1).action.fn();
  assert.deepEqual(ids(), old);
});

test("üst üste iki öneri geçilince bir kez başka tarz teklif edilir", async (ctx) => {
  await discover(ctx);
  const offers = () => useToastStore.getState().toasts.filter((x) => x.action).length;
  tp.position = 12;
  await S.getState().next();
  assert.equal(offers(), 0);
  tp.position = 12;
  await S.getState().next();
  assert.equal(offers(), 1);
  tp.position = 12;
  await S.getState().next();
  assert.equal(offers(), 1);
});

/** Çıkışta yazılan son dinlemenin bağlamı, süresi. */
const lastPlay = () => plays.at(-1);

test("filtre değişince bırakılan şarkı, ÇALDIĞI andaki filtreyle yazılır", async (ctx) => {
  ctx.after(() => S.setState({ discoveryFilters: [] }));
  await discover(ctx);
  tp.position = 90;
  globalThis.__recs = recs("b");
  S.getState().setDiscoveryFilters(["phonk"]);
  await S.getState().startDiscovery({ force: true });
  assert.equal(lastPlay().context, null, "filtresiz Keşfet şarkısı");
  tp.position = 90;
  globalThis.__recs = recs("c");
  S.getState().setDiscoveryFilters([]);
  await S.getState().startDiscovery({ force: true });
  assert.equal(lastPlay().context, "filter", "filtreli Keşfet şarkısı");
});

test("bağlantı beklerken geçilen şarkının dinlenen kısmı kaybolmaz", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const list = tracks(3);
  await S.getState().playNow(list[0], list);
  noteHeard(S.getState().current.uid);
  Object.assign(eng, { fail: () => true, errorText: "UnknownHostException: resolve host" });
  await S.getState().reconnect(150_000);
  assert.equal(eng.silenced, true);
  await S.getState().next();
  assert.deepEqual(plays.map((p) => [p.id, p.ms]), [["t0", 150_000]]);
});

test("öneri beklenirken üst üste \"sonraki\" aynı dinlemeyi bir kez yazar", async (ctx) => {
  const open = gate(ctx, "__recGate");
  const list = tracks(1);
  await S.getState().playNow(list[0], list);
  tp.position = 40;
  const presses = [S.getState().next(), S.getState().next(), S.getState().next()];
  await settle();
  open();
  await Promise.all(presses);
  assert.equal(plays.length, 1);
});

test("akışı yarıda kesilen şarkı ne bitmiş ne de geçilmiş sayılır", async () => {
  const list = tracks(4);
  await S.getState().playNow(list[0], list);
  // Üç kez yeniden bağlanıp vazgeçildi: 200 saniyelik şarkının 20. saniyesi.
  await onAdvancedTo(S.getState().queue[1].uid, { positionMs: 20_000, durationMs: 200_000 });
  assert.equal(plays.length, 0);
  await onAdvancedTo(S.getState().queue[2].uid, { positionMs: 199_000, durationMs: 200_000 });
  assert.deepEqual(plays.map((p) => [p.id, p.ms]), [["t1", 199_000]]);
});

test("başka cihazdan devralmak telefondaki dinlemeyi yazar, Keşfet'i kenara koyar, müziği başlatmaz", async (ctx) => {
  await discover(ctx);
  tp.position = 80;
  const loads = eng.started.length;
  const remote = { mode: "normal", queue: tracks(3), queueIndex: 1, positionMs: 60_000, seeds: [], filters: [] };
  await S.getState().adoptRemoteQueue(remote);
  assert.deepEqual(plays.map((p) => [p.id, p.ms]), [["a0", 80_000]]);
  assert.equal(S.getState().savedDiscovery.positionMs, 80_000);
  assert.equal(S.getState().current.id, "t1");
  assert.equal(wantsPlayback(), false);
  assert.equal(eng.started.length, loads);
  // Öteki cihazda dinlenen kısım, oynat'a basılıp ses gelmeden geçilse de burada yazılmaz.
  tp.position = 60;
  await S.getState().toggle();
  await S.getState().next();
  assert.equal(plays.length, 1);
});

/** Uygulama kapandı ve yeniden açıldı: kayıtlı durumdan geri yükler. */
function reopen(state) {
  eng.loaded = null;
  S.setState({ queue: [], current: null, index: -1, discoveryFilters: [] });
  useSettingsStore.setState({ resumeState: JSON.stringify(state) });
  S.getState().restore();
}

test("gece yarıda kalan şarkı, sabah geçilince gecenin saatiyle yazılır", async (ctx) => {
  ctx.after(() => useSettingsStore.setState({ resumeState: "" }));
  const night = Date.now() - 9 * 3600_000;
  const state = { mode: "queue", queue: tracks(3), queueIndex: 0, positionMs: 120_000, savedAt: night + 60_000 };
  reopen({ ...state, heardAt: night });
  await S.getState().next();
  assert.deepEqual(plays.map((p) => [p.id, p.ms, p.heardAt]), [["t0", 120_000, night]]);
  // Eski sürümün kaydında dinleme saati yok: kayıt saati kullanılır.
  reopen(state);
  await S.getState().next();
  assert.equal(plays[1].heardAt, night + 60_000);
  // Başka cihazdan devralınıp burada hiç çalmayan şarkı yazılmaz.
  reopen({ ...state, heardAt: null });
  await S.getState().next();
  assert.equal(plays.length, 2);
});

test("filtre işareti şarkıyla taşınır: başarısız filtre ve yeniden açılış onu değiştirmez", async (ctx) => {
  ctx.after(() => { S.setState({ discoveryFilters: [] }); useSettingsStore.setState({ resumeState: "" }); });
  await discover(ctx);
  globalThis.__recs = [];
  S.getState().setDiscoveryFilters(["phonk"]);
  await S.getState().startDiscovery({ force: true }); // sonuç gelmedi: eski sıra sürüyor
  await S.getState().next();
  tp.position = 90;
  await S.getState().next();
  assert.equal(lastPlay().context, null);
  const { queue, index, discoveryFilters } = S.getState();
  const saved = { mode: "discovery", queue, queueIndex: index, filters: discoveryFilters, positionMs: 90_000, savedAt: Date.now() };
  reopen(saved);
  await S.getState().next();
  assert.equal(lastPlay().context, null);
  // İşareti olmayan eski kayıt: kayıtlı filtreye bakılır.
  reopen({ ...saved, queue: queue.map(({ filtered: _drop, ...i }) => i) });
  await S.getState().next();
  assert.equal(lastPlay().context, "filter");
});

test("önden hazırlanırken filtre değişirse eski türdeki parti kullanılmaz", async (ctx) => {
  ctx.after(() => S.setState({ discoveryFilters: [] }));
  const open = gate(ctx, "__recGate");
  globalThis.__recs = recs("eski");
  const warming = prewarmDiscovery();
  S.getState().setDiscoveryFilters(["phonk"]);
  open();
  await warming;
  await discover(ctx, "yeni");
  assert.ok(ids().every((id) => id.startsWith("yeni")));
});

test("kulaklıktan açılış: istek sürerse çalar, açılış sürerken duraklatılırsa çalmaz", async () => {
  const list = tracks(2);
  const cold = () => {
    setWantPlaying(false);
    eng.started.length = 0;
    S.setState({ queue: list.map((t, i) => ({ ...t, uid: `u${i}` })), index: 0, current: { ...list[0], uid: "u0" }, loading: false });
    Object.assign(headset, { asked: true, dropped: 0 });
  };
  cold();
  boot.during = () => (headset.asked = false); // duraklat ya da ikinci basış
  await recoverPlayback();
  assert.deepEqual([eng.started.length, headset.dropped], [0, 1]);

  cold();
  boot.during = null;
  await recoverPlayback();
  assert.deepEqual([eng.started.length, headset.dropped, headset.asked], [1, 0, false]);
});
