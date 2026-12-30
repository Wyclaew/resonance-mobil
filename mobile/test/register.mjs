// `node --import ./test/register.mjs --test …` — uygulama TypeScript'ini expo/RN olmadan
// yükler: takma adları çözer, yerel (native) modülleri küçük taklitlerle değiştirir.
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MOBILE = path.resolve(import.meta.dirname, "..");
const stub = (name) => pathToFileURL(path.join(import.meta.dirname, "stubs", name)).href;

const PACKAGES = {
  "@tauri-apps/api/core": pathToFileURL(path.join(MOBILE, "src/lib/tauriShim.ts")).href,
  "react-native-track-player": stub("track-player.mjs"),
};

/** Taklit edilen uygulama dosyaları; `FAKES=store|engine|styles` seçer. */
const FAKES = {
  store: {
    "src/lib/boot.ts": "boot.mjs",
    "src/audio/player.ts": "engine.mjs",
    "src/lib/history.ts": "history.mjs",
    "src/lib/downloads.ts": "downloads.mjs",
    "src/store/useDownloadStore.ts": "downloadstore.mjs",
    "src/lib/listRecommend.ts": "pradio.mjs",
  },
  engine: { "src/lib/downloads.ts": "downloads.mjs" },
  styles: {
    "src/lib/downloads.ts": "downloads.mjs",
    "src/lib/db.ts": "styles.mjs",
    "src/lib/sync/client.ts": "styles.mjs",
    "src/lib/sync/engine.ts": "styles.mjs",
  },
};
const fakes = FAKES[process.env.FAKES] ?? {};

globalThis.__DEV__ = false;
// Uygulamanın kendi günlükleri test çıktısını boğmasın (VERBOSE=1 ile açılır).
if (!process.env.VERBOSE) for (const level of ["log", "warn", "error"]) console[level] = () => {};

registerHooks({
  resolve(spec, ctx, next) {
    if (PACKAGES[spec]) return { url: PACKAGES[spec], shortCircuit: true };
    if (/^(expo|react-native|@react-native|@supabase|nativewind)/.test(spec)) {
      return { url: `${stub("native.mjs")}?p=${spec}`, shortCircuit: true };
    }
    if (spec.startsWith(".") && ctx.parentURL?.startsWith("file:")) {
      const base = path.resolve(path.dirname(fileURLToPath(ctx.parentURL)), spec);
      for (const file of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) {
        if (!existsSync(file) || !/\.\w+$/.test(file)) continue;
        const rel = path.relative(MOBILE, file);
        if (rel.startsWith("modules/")) return { url: stub("extractor.mjs"), shortCircuit: true };
        if (fakes[rel]) return { url: stub(fakes[rel]), shortCircuit: true };
        return { url: pathToFileURL(file).href, shortCircuit: true };
      }
    }
    return next(spec, ctx);
  },
});

const values = new Map();
globalThis.localStorage = {
  getItem: (k) => values.get(k) ?? null,
  setItem: (k, v) => void values.set(k, String(v)),
  removeItem: (k) => void values.delete(k),
};
