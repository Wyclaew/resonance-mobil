import { readStoredProfile } from "./playlistPrefs";
import { LIST_BLOCK_PREFIX, LIST_PRIOR_PREFIX, SNOOZE_PREFIX } from "./recBlocks";
import { loadSettings, setSetting } from "./settings";

/**
 * v1.0.7'ye kadar yalnız bu telefonda duran öğrenme verisi BİR KEZ senkronlanan ayarlara
 * taşınır; sonrasında tek kaynak ortak `recBlocks.ts`:
 *  - "30 gün önerme" ve "bu listede önerme" işaretleri,
 *  - listelerin eski sanatçı sayaçları (v1.0.6 dinlemenin listesini yazmıyordu, geçmişten
 *    yeniden üretilemez → zayıf önsel).
 * Eski kayıtlar silinmez; ayarda zaten olan değerin üstüne yazılmaz.
 */
const DONE_KEY = "resonance.recBlocksMigrated";
const OLD_SNOOZE_KEY = "resonance.snoozed";

const storage = () => (globalThis as { localStorage?: Storage }).localStorage;

function oldSnoozes(now: number): [core: string, until: number][] {
  try {
    const map = JSON.parse(storage()?.getItem(OLD_SNOOZE_KEY) ?? "{}") as Record<string, unknown>;
    return Object.entries(map ?? {}).filter((e): e is [string, number] => typeof e[1] === "number" && e[1] > now);
  } catch {
    return [];
  }
}

export async function migrateRecBlocks(playlistIds: string[], now = Date.now()): Promise<void> {
  if (storage()?.getItem(DONE_KEY)) return;
  const existing = await loadSettings();
  const add = async (key: string, value: string) => {
    if (existing[key] === undefined) await setSetting(key, value);
  };
  for (const [core, until] of oldSnoozes(now)) if (core) await add(SNOOZE_PREFIX + core, String(until));
  for (const id of playlistIds) {
    const old = readStoredProfile(id);
    for (const core of Array.isArray(old.blockedCores) ? old.blockedCores : []) {
      if (typeof core === "string" && core) await add(`${LIST_BLOCK_PREFIX}${id}.${core}`, "1");
    }
    const counters = old.artists && typeof old.artists === "object" ? Object.entries(old.artists) : [];
    const artists = Object.fromEntries(counters.filter(([, n]) => typeof n === "number" && n !== 0));
    if (Object.keys(artists).length) await add(LIST_PRIOR_PREFIX + id, JSON.stringify({ at: now, artists }));
  }
  storage()?.setItem(DONE_KEY, "1");
}
