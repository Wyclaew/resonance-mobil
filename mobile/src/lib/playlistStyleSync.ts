import { create } from "zustand";

import { getDb } from "./db";
import { readStoredProfile } from "./playlistPrefs";
import {
  getPlaylistStyle,
  hasStyle,
  loadPlaylistStyles as loadShared,
  setPlaylistStyle,
  type PlaylistStyle,
} from "./playlistProfile";
import { getSupabase, getUserId } from "./sync/client";
import { subscribeSync } from "./sync/engine";
import { parseStyle } from "./tasteCore";

/**
 * Listenin SEÇİLEN tarzı ortak dosyada (`playlistProfile.ts`) ve `playlists.style_json`
 * sütunundadır. Burada yalnız telefonun iki işi var: ekranların tazelenmesi ve
 * v1.0.6'ya kadar cihazda duran tarzların bir kez o sütuna taşınması.
 */
type Row = { id: string; style_json: string | null };

/** Yerel tarzların bir kereliğine senkronlanan sütuna taşındığı işareti. */
const MIGRATED_KEY = "resonance.stylesMigrated";

const storage = () => (globalThis as { localStorage?: Storage }).localStorage;
const migrated = () => !!storage()?.getItem(MIGRATED_KEY);

/** Tarzlar değişti → çipleri gösteren ekranlar yeniden okur. */
const useStyleVersion = create<{ n: number }>(() => ({ n: 0 }));
const changed = () => useStyleVersion.setState((s) => ({ n: s.n + 1 }));

export function usePlaylistStyle(id: string | undefined): PlaylistStyle {
  useStyleVersion((s) => s.n);
  return getPlaylistStyle(id ?? "");
}

/** Cihazda kalmış eski tarz; varsayılansa (taşınacak bir şey yok) null. */
function legacyStyle(id: string): PlaylistStyle | null {
  const style = parseStyle(JSON.stringify(readStoredProfile(id)));
  return style && (hasStyle(style) || !style.isolate) ? style : null;
}

/**
 * Açılışta ve başka cihazdan değişiklik gelince. Taşıma henüz yapılamadıysa (oturum yok,
 * ağ yok) eski tarz sütuna DAMGASIZ yazılır: telefonda hemen geçerli olur, buluta gitmez,
 * buluttan gelen daha yeni tarz onu ezer.
 */
export async function loadPlaylistStyles(): Promise<void> {
  if (!migrated()) {
    const db = await getDb();
    for (const { id } of await db.select<Row[]>("SELECT id FROM playlists WHERE deleted = 0 AND style_json IS NULL")) {
      const style = legacyStyle(id);
      if (!style) continue;
      // sql-check: damga bilerek yok (yukarıdaki not).
      await db.execute("UPDATE playlists SET style_json = $1 WHERE id = $2 AND style_json IS NULL", [JSON.stringify(style), id]);
    }
  }
  await loadShared();
  changed();
}

export async function savePlaylistStyle(id: string, style: PlaylistStyle): Promise<void> {
  const saving = setPlaylistStyle(id, style);
  changed(); // bellek kopyası hemen değişti
  await saving;
}

/**
 * v1.0.6'ya kadar tarzlar yalnız bu telefondaydı → bir kez buluta taşınır.
 * ⚠️ Başka cihazda seçilmiş tarzı EZMEMELİ: yalnız sütunda hâlâ telefonun eski tarzı duran
 * listeler için, buluttaki değer boşsa damgalanır. Bulut okunamazsa sonraki tura kalır.
 */
export async function migrateLocalStyles(): Promise<void> {
  if (migrated()) return;
  const supabase = getSupabase();
  if (!supabase || !(await getUserId())) return;
  await loadPlaylistStyles();
  const db = await getDb();
  const rows = await db.select<Row[]>("SELECT id, style_json FROM playlists WHERE deleted = 0 AND style_json IS NOT NULL");
  const ids = rows.filter((r) => JSON.stringify(legacyStyle(r.id)) === r.style_json).map((r) => r.id);
  if (ids.length) {
    const { data, error } = await supabase.from("playlists").select("id,style_json").in("id", ids);
    if (error) throw new Error(error.message);
    const cloud = new Map((data as Row[]).map((r) => [r.id, r.style_json]));
    for (const id of ids) await setPlaylistStyle(id, parseStyle(cloud.get(id)) ?? getPlaylistStyle(id));
    changed();
  }
  storage()?.setItem(MIGRATED_KEY, "1");
}

/** İlk başarılı senkron turunun ardından taşımayı dener (tur başına en çok bir kez). */
export function installStyleMigration(): void {
  let busy = false;
  let doneFor: number | null = null;
  subscribeSync(({ status, lastSyncAt }) => {
    if (status !== "idle" || !lastSyncAt || busy || lastSyncAt === doneFor) return;
    busy = true;
    doneFor = lastSyncAt;
    void migrateLocalStyles()
      .catch((e) => console.warn("[liste tarzı] taşınamadı, sonraki turda denenecek:", e))
      .finally(() => {
        busy = false;
      });
  });
}
