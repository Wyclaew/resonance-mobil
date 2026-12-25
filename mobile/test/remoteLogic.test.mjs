import test from "node:test";
import assert from "node:assert/strict";

const L = await import("../src/lib/remoteLogic.ts");

const NOW = Date.parse("2026-12-25T12:00:00Z");
const iso = (ms) => new Date(ms).toISOString();
const row = (o) => ({ deviceName: "Mac", title: "A", playing: false, positionMs: 0, durationMs: 200_000, updatedAt: NOW, ...o });

test("görünürlük sunucu saatine bakar, telefon satırı gösterilmez", () => {
  const HOUR = 3_600_000;
  // Bilgisayarın saati 5 saat geri: updated_at eski görünür ama satır az önce yazıldı.
  const at = L.rowTime(NOW - 5 * HOUR, iso(NOW - 10_000));
  assert.equal(at, NOW - 10_000);
  // Olağan senkron gecikmesinde cihazın kendi saati korunur (konum tahmini).
  assert.equal(L.rowTime(NOW - 9_000, iso(NOW)), NOW - 9_000);

  assert.ok(L.pickDevice([row({ updatedAt: NOW - 11 * HOUR })], NOW));
  assert.equal(L.pickDevice([row({ updatedAt: NOW - 13 * HOUR })], NOW), null);
  assert.equal(L.pickDevice([row({ playing: true, updatedAt: NOW - 4 * 60_000 })], NOW), null);
  assert.equal(L.pickDevice([row({ deviceName: "Android" })], NOW), null);
  const playing = row({ deviceName: "Windows", playing: true, updatedAt: NOW - 60_000 });
  assert.equal(L.pickDevice([row({}), playing], NOW), playing);

  assert.equal(L.clockOffset(new Date(NOW).toUTCString(), NOW - 120_100, NOW - 119_900), 120_000);
  assert.equal(L.clockOffset(null, NOW, NOW), null);
});

test("oy yalnız komutun verildiği şarkıda sayılır", () => {
  const want = { trackId: "youtube:a", deviceId: "mac", dir: 1, sentAt: NOW };
  const vote = { track_id: "youtube:a", device_id: "mac", value: 1, created_at: NOW + 500 };
  assert.ok(L.isVoteCounted([vote], want));
  assert.ok(!L.isVoteCounted([{ ...vote, track_id: "youtube:b" }], want)); // sıradakine geçmiş
  assert.ok(!L.isVoteCounted([{ ...vote, value: -1 }], want));
  assert.ok(!L.isVoteCounted([{ ...vote, device_id: "win" }], want));
  assert.ok(!L.isVoteCounted([{ ...vote, created_at: NOW - 3_600_000 }], want));
});

test("oy durumu: bekliyor, iletildi, sayıldı, yanıt yok", () => {
  const none = { commandGone: false, counted: false };
  const gone = { commandGone: true, counted: false };
  assert.equal(L.nextVotePhase("pending", none, 5_000), "pending");
  assert.equal(L.nextVotePhase("pending", none, L.VOTE_REPLY_MS), "noReply");
  assert.equal(L.nextVotePhase("pending", gone, 2_000), "delivered");
  // Bilgisayar aldı ama reddetmiş olabilir → "sayıldı" denmez.
  assert.equal(L.nextVotePhase("delivered", gone, 60_000), "delivered");
  assert.equal(L.nextVotePhase("delivered", { commandGone: true, counted: true }, 12_000), "counted");
  assert.equal(L.nextVotePhase("noReply", { commandGone: true, counted: true }, 20_000), "noReply");
});
