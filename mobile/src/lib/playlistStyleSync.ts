import { getDb } from "./db";
import { getProfile, hasStyle, updateProfile, type PlaylistProfile } from "./playlistProfile";
import { getSupabase, getUserId } from "./sync/client";
import { notifyLocalChange, subscribeSync } from "./sync/engine";

/**
 * Listenin SEÇİLEN tarzı iki cihazda ortak: `playlists.style_json` (masaüstü v1.9.9,
 * migration v11). `playlistProfile.ts`'teki yerel kopya eşzamanlı okunur (çalma sırasında
 * veritabanı beklenemez); sıklık, "bu listede önerme" ve öğrenilen puanlar cihaza özel kalır.
 */
type Style = Pick<PlaylistProfile, "filters" | "styles" | "isolate">;
type Row = { id: string; style_json: string | null };

/** Yerel tarzların bir kereliğine senkronlanan sütuna taşındığı işareti. */
const MIGRATED_KEY = "resonance.stylesMigrated";

const storage = () => (globalThis as { localStorage?: Storage }).localStorage;

function parseStyle(raw: string): Style | null {
  try {
    const p = JSON.parse(raw) as Partial<Style> | null;
    if (!p || typeof p !== "object") return null;
    return {
      filters: Array.isArray(p.filters) ? p.filters : [],
      styles: Array.isArray(p.styles) ? p.styles : [],
      isolate: p.isolate !== false,
    };
  } catch {
    return null;
  }
}

const pick = (p: PlaylistProfile): Style => ({ filters: p.filters, styles: p.styles, isolate: p.isolate });
const isDefault = (p: PlaylistProfile): boolean => !hasStyle(p) && p.isolate;

/** Açılışta ve başka cihazdan değişiklik gelince: sütundaki tarz yerel kopyayı ezer. */
export async function loadPlaylistStyles(): Promise<void> {
  const db = await getDb();
  const rows = await db.select<Row[]>("SELECT id, style_json FROM playlists WHERE deleted = 0 AND style_json IS NOT NULL");
  for (const { id, style_json } of rows) {
    const style = style_json ? parseStyle(style_json) : null;
    if (style && JSON.stringify(style) !== JSON.stringify(pick(getProfile(id)))) updateProfile(id, style);
  }
}

async function writeStyle(id: string): Promise<void> {
  const db = await getDb();
  await db.execute("UPDATE playlists SET style_json = $1, updated_at = $2 WHERE id = $3", [
    JSON.stringify(pick(getProfile(id))),
    Date.now(),
    id,
  ]);
  notifyLocalChange();
}

/** Tarz penceresinin "kaydet"i: yerel kopya hemen, senkronlanan sütun ardından. */
export async function savePlaylistStyle(id: string, patch: Partial<PlaylistProfile>): Promise<void> {
  updateProfile(id, patch);
  await writeStyle(id);
}

/**
 * v1.0.6'ya kadar tarzlar yalnız bu telefondaydı → bir kez sütuna taşınır.
 * ⚠️ Başka cihazda seçilmiş tarzı EZMEMELİ: yalnız burada boş olan, varsayılandan farklı
 * listeler için, buluttaki değer de boşsa yazılır. Bulut okunamazsa sonraki tura kalır.
 */
export async function migrateLocalStyles(): Promise<void> {
  if (storage()?.getItem(MIGRATED_KEY)) return;
  const supabase = getSupabase();
  if (!supabase || !(await getUserId())) return;
  const db = await getDb();
  const empty = await db.select<Row[]>("SELECT id, style_json FROM playlists WHERE deleted = 0 AND style_json IS NULL");
  const ids = empty.map((r) => r.id).filter((id) => !isDefault(getProfile(id)));
  if (ids.length) {
    const { data, error } = await supabase.from("playlists").select("id,style_json").in("id", ids);
    if (error) throw new Error(error.message);
    const cloud = new Map((data as Row[]).map((r) => [r.id, r.style_json]));
    for (const id of ids) {
      const theirs = parseStyle(cloud.get(id) ?? "");
      if (theirs) updateProfile(id, theirs);
      await writeStyle(id);
    }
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
