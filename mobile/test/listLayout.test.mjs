import assert from "node:assert/strict";
import test from "node:test";

import { indexAt, isLongList, offsetToShow, rowOffset, scrollRatio, trackRowHeight } from "../src/lib/listLayout.ts";

test("satır yüksekliği: not ve büyük yazı satırı uzatır, küçük yazı kısaltmaz", () => {
  assert.equal(trackRowHeight(1), 62);
  assert.equal(trackRowHeight(0.85), 62);
  assert.equal(trackRowHeight(NaN), 62);
  assert.ok(trackRowHeight(1, true) > 62);
  assert.ok(trackRowHeight(2) > trackRowHeight(1.3));
  assert.ok(trackRowHeight(2, true) > trackRowHeight(2));
});

test("konum ve satır birbirinin tersi; başlık hesaba katılır", () => {
  const l = { header: 300, row: 62, count: 300 };
  for (const i of [0, 1, 150, 299]) {
    assert.equal(indexAt(l, rowOffset(l, i)), i);
    assert.equal(indexAt(l, rowOffset(l, i) + 61), i);
  }
  assert.equal(indexAt(l, 0), 0);
  assert.equal(indexAt(l, 1e9), 299);
  assert.equal(indexAt({ ...l, count: 0 }, 500), -1);
});

test("çalana git listenin uçlarını aşmaz; kısa listede tutamaç yok", () => {
  const l = { header: 300, row: 62, count: 300 };
  const content = 300 + 62 * 300 + 100;
  assert.equal(offsetToShow(l, 0, 700, content), Math.max(0, 300 - 700 / 3));
  assert.equal(offsetToShow(l, 299, 700, content), content - 700);
  assert.equal(offsetToShow({ ...l, count: 2 }, 1, 700, 424), 0);
  assert.equal(scrollRatio(50, 700, 600), 0);
  assert.equal(scrollRatio(content, 700, content), 1);
  assert.equal(isLongList(700, 2000), false);
  assert.equal(isLongList(700, content), true);
});
