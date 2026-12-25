// Dar lint: yalnız çalışma anında hataya dönüşen kurallar. Biçim ve üslup kuralı eklenmez.
// Masaüstünden kopyalanan dosyalar orada denetlenir (scripts/core-manifest.json).
import { readFileSync } from "node:fs";

import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

const core = JSON.parse(readFileSync(new URL("../scripts/core-manifest.json", import.meta.url), "utf8"));

export default tseslint.config(
  { ignores: ["node_modules/**", "android/**", "ios/**", ".expo/**", ...Object.keys(core.files).map((f) => `src/${f}`)] },
  {
    files: ["app/**/*.{ts,tsx}", "src/**/*.{ts,tsx}", "modules/**/*.ts"],
    languageOptions: { parser: tseslint.parser, parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    plugins: { "@typescript-eslint": tseslint.plugin, "react-hooks": reactHooks },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
      // Beklenmeyen söz: hatası kaybolur, sırası bozulur.
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: false }],
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      "no-constant-condition": ["error", { checkLoops: false }],
      "no-self-assign": "error",
      "no-unsafe-finally": "error",
    },
  }
);
