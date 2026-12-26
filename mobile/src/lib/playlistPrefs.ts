import { create } from "zustand";

/**
 * Listenin CİHAZA ÖZEL tercihleri. Tarz (`playlists.style_json`) ve öğrenilen zevk
 * (`play_history` + oylardan türetilir) ortak dosyada: `playlistProfile.ts`.
 *
 * Aynı depolama kaydında v1.0.7'ye kadar tarz, sanatçı sayaçları ve "bu listede önerme"
 * işaretleri de duruyordu; `playlistStyleSync.ts` ve `recBlocksMigrate.ts` bir kez taşır.
 * Kayıttaki eski alanlar silinmez.
 */
export interface PlaylistPrefs {
  /** Önerili karışıkta kaç şarkıda bir öneri (0 = genel ayar `recEveryN`). */
  everyN: number;
  /** Wi-Fi'da eksik şarkıları kendiliğinden indir (listeyi çevrimdışı tut). */
  keepOffline: boolean;
  /** Listenin seçilen sıralaması ("" = liste sırası). */
  sort: string;
}

const PREFIX = "resonance.plProfile.";
const DEFAULT: PlaylistPrefs = { everyN: 0, keepOffline: false, sort: "" };
/** Çevrimdışı tutulan listelerin dizini (açılış işi tercihleri tek tek taramasın). */
const OFFLINE_INDEX = "resonance.offlineLists";

const storage = (): Storage | null => (globalThis as { localStorage?: Storage }).localStorage ?? null;

/** Depodaki ham kayıt; v1.0.7 öncesinin tarz ve sayaç alanlarını da içerir. */
export function readStoredProfile(id: string): Record<string, unknown> {
  try {
    const p = JSON.parse(storage()?.getItem(PREFIX + id) ?? "{}") as unknown;
    return p && typeof p === "object" ? (p as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function read(id: string): PlaylistPrefs {
  const p = readStoredProfile(id);
  return {
    everyN: typeof p.everyN === "number" && p.everyN > 0 ? p.everyN : 0,
    keepOffline: p.keepOffline === true,
    sort: typeof p.sort === "string" ? p.sort : "",
  };
}

/** Ekranlar abone olur (çevrimdışı düğmesi değişince tazelensin). */
const usePrefs = create<{ byId: Record<string, PlaylistPrefs> }>(() => ({ byId: {} }));

export function getPlaylistPrefs(id: string): PlaylistPrefs {
  return usePrefs.getState().byId[id] ?? read(id);
}

export function usePlaylistPrefs(id: string | undefined): PlaylistPrefs {
  const cached = usePrefs((s) => (id ? s.byId[id] : undefined));
  return cached ?? (id ? read(id) : DEFAULT);
}

export function updatePlaylistPrefs(id: string, patch: Partial<PlaylistPrefs>): void {
  const next = { ...getPlaylistPrefs(id), ...patch };
  usePrefs.setState((s) => ({ byId: { ...s.byId, [id]: next } }));
  try {
    storage()?.setItem(PREFIX + id, JSON.stringify({ ...readStoredProfile(id), ...next }));
  } catch (e) {
    console.warn("[liste tercihi] kaydedilemedi:", e);
  }
}

export function offlineListIds(): string[] {
  try {
    const parsed = JSON.parse(storage()?.getItem(OFFLINE_INDEX) ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function setKeepOffline(id: string, on: boolean): void {
  updatePlaylistPrefs(id, { keepOffline: on });
  const ids = offlineListIds().filter((x) => x !== id);
  try {
    storage()?.setItem(OFFLINE_INDEX, JSON.stringify(on ? [...ids, id] : ids));
  } catch (e) {
    console.warn("[liste tercihi] çevrimdışı dizini yazılamadı:", e);
  }
}
