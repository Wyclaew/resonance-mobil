import { getDb } from "./db";
import { artistKey, effectiveArtist, tasteArtist } from "./learning";

/** Öğrenme çekirdeği sanatçıyı yazım farkı silinmiş anahtarla tutar; ekranda okunur adı gösterilir. */
export async function listArtistNames(playlistId: string): Promise<Map<string, string>> {
  const db = await getDb();
  const rows = await db.select<{ title: string; artist: string }[]>(
    `SELECT title, artist FROM tracks
      WHERE id IN (SELECT track_id FROM playlist_tracks WHERE playlist_id = $1)
         OR id IN (SELECT track_id FROM play_history WHERE playlist_id = $1)
         OR id IN (SELECT track_id FROM votes WHERE playlist_id = $1)`,
    [playlistId]
  );
  const names = new Map<string, string>();
  for (const r of rows) {
    const key = tasteArtist(r.title, r.artist);
    if (!names.has(key)) names.set(key, key === artistKey(r.artist) ? r.artist.trim() : effectiveArtist(r));
  }
  return names;
}
