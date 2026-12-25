// `playlistStyleSync.ts` için: gerçek SQLite + bellekte bulut.
import { DatabaseSync } from "node:sqlite";

import { MIGRATIONS } from "../../src/db/migrations.ts";
import { runMigrations } from "../../src/lib/dbMigrate.ts";

export const raw = new DatabaseSync(":memory:");
await runMigrations(
  { execAsync: async (s) => raw.exec(s), getFirstAsync: async (s) => raw.prepare(s).get() ?? null },
  MIGRATIONS
);
const run = (sql) => raw.prepare(sql.replace(/\$(\d+)/g, "?$1"));
export const getDb = async () => ({
  select: async (sql, args = []) => run(sql).all(...args),
  execute: async (sql, args = []) => run(sql).run(...args),
});
export const isTauri = () => true;

export const cloud = { rows: [], error: null, user: "u1", pushes: 0 };
export const getUserId = async () => cloud.user;
export const getSupabase = () => ({
  from: () => ({
    select: () => ({
      in: async (_c, ids) => ({ data: cloud.rows.filter((r) => ids.includes(r.id)), error: cloud.error }),
    }),
  }),
});
export const notifyLocalChange = () => void cloud.pushes++;
export const subscribeSync = () => () => {};
export const isSyncedSetting = () => false;
