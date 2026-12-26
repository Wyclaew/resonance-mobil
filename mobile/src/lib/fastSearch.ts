import * as Extractor from "../../modules/resonance-extractor";
import { prewarmUrls } from "../audio/urlCache";
import type { Track } from "../types";
import { getDb } from "./db";
import { onCellular } from "./mobileSettings";
import { fold } from "./versionMatch";

/**
 * Arama hızı (kullanıcı isteği 2026-11; Spotify'ın "önce yerel, sonra ağ" düzeni):
 *  1. KÜTÜPHANE anında: her tuşta yerel SQLite'tan (ağ yok, ~ms) eşleşen parçalar.
 *  2. ÖNBELLEK: aynı sorgu (geri silme, geçmişten seçme) ağa ikinci kez gitmez.
 *  3. ISITMA: ilk sonucun akış adresi önden çözülür → dokununca bekleme olmaz.
 */
const CACHE_LIMIT = 40;
const CACHE_TTL_MS = 10 * 60 * 1000;
const LIBRARY_LIMIT = 6;

const cache = new Map<string, { at: number; tracks: Track[] }>();

const keyOf = (q: string) => q.trim().toLocaleLowerCase();

export function cachedSearch(query: string): Track[] | null {
  const hit = cache.get(keyOf(query));
  if (!hit || Date.now() - hit.at > CACHE_TTL_MS) return null;
  return hit.tracks;
}

export async function searchRemote(query: string, limit: number): Promise<Track[]> {
  const cached = cachedSearch(query);
  if (cached) return cached;
  const tracks = await Extractor.search(query, limit, true);
  const key = keyOf(query);
  cache.delete(key);
  cache.set(key, { at: Date.now(), tracks });
  // En eskisi düşer (Map ekleme sırasını korur).
  const oldest = cache.keys().next().value;
  if (cache.size > CACHE_LIMIT && oldest !== undefined) cache.delete(oldest);
  return tracks;
}

/** İlk sonucu ısıt — yalnız Wi-Fi'da (mobil veride boşa çözüm yapma). */
export function prewarmTop(tracks: Track[]): void {
  if (onCellular()) return;
  const ids = tracks
    .filter((t) => t.source === "youtube")
    .slice(0, 1)
    .map((t) => t.sourceId);
  if (ids.length) void prewarmUrls(ids);
}

interface Row {
  id: string;
  source: string;
  source_id: string;
  title: string;
  artist: string;
  album: string | null;
  duration_ms: number;
  thumbnail: string | null;
  added_at: number;
}

/**
 * ⛔ BUG'DI: SQLite `LIKE` yalnız ASCII'de büyük/küçük ayırmıyor → "şarkı" yazınca
 * "ŞARKI", "isik" yazınca "Işık" bulunmuyordu. Eşleşme `fold` ile bellekte yapılır;
 * kütüphane birkaç yüz satır, her tuşta okunmasın diye kısa süre saklanır.
 */
const LIBRARY_TTL_MS = 30_000;
let library: { at: number; rows: Promise<{ text: string; track: Track }[]> } | null = null;

async function readLibrary(): Promise<{ text: string; track: Track }[]> {
  const db = await getDb();
  const rows = await db.select<Row[]>(
    `SELECT t.id, t.source, t.source_id, t.title, t.artist, t.album, t.duration_ms, t.thumbnail, t.added_at
       FROM tracks t LEFT JOIN (SELECT track_id, COUNT(*) AS n FROM play_history GROUP BY track_id) h
         ON h.track_id = t.id
      WHERE t.title != ''
      ORDER BY COALESCE(h.n, 0) DESC`
  );
  return rows.map((r) => ({
    text: fold(`${r.title} ${r.artist}`),
    track: {
      id: r.id,
      source: r.source as Track["source"],
      sourceId: r.source_id,
      title: r.title,
      artist: r.artist,
      album: r.album ?? undefined,
      durationMs: r.duration_ms,
      thumbnail: r.thumbnail ?? undefined,
      addedAt: r.added_at,
    },
  }));
}

/** Kütüphanedeki eşleşmeler (her kelime başlıkta ya da sanatçıda); çok dinlenenler önce. */
export async function searchLibrary(query: string): Promise<Track[]> {
  const words = fold(query.trim()).split(/\s+/).filter(Boolean).slice(0, 4);
  if (!words.length) return [];
  if (!library || Date.now() - library.at > LIBRARY_TTL_MS) library = { at: Date.now(), rows: readLibrary() };
  const mine = library;
  try {
    const rows = await mine.rows;
    return rows
      .filter((r) => words.every((w) => r.text.includes(w)))
      .slice(0, LIBRARY_LIMIT)
      .map((r) => r.track);
  } catch (e) {
    if (library === mine) library = null;
    throw e;
  }
}
