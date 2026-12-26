// Ortak öğrenme çekirdeği: masaüstüyle AYNI örnekler, aynı beklenen değerler (docs/LEARNING.md).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import * as core from "../src/lib/learning/index.ts";
import { firstDifference, runCase } from "./fixtures/learning/run.ts";

const dir = path.join(import.meta.dirname, "fixtures/learning");
for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
  test(`ortak öğrenme örnekleri: ${file}`, () => {
    const data = JSON.parse(readFileSync(path.join(dir, file), "utf8"));
    assert.equal(data.learningVersion, core.LEARNING_VERSION);
    for (const c of data.cases) assert.equal(firstDifference(runCase(core, c), c.expected), null, c.name);
  });
}
