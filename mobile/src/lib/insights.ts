import { getDb } from "./db";

/**
 * İstatistik sorguları — masaüstü `StatsView` ile aynı SQL. Ekrandan ayrı
 * tutuldu: aynı sayılar ana sayfada ve yıllık özette de kullanılabilsin.
 */

export interface TopRow {
  name: string;
  /** Sanatçı satırında sanatçı adı; parça satırında parçanın sanatçısı. */
  artist?: string;
  plays: number;
  ms: number;
}

export interface RangeStats {
  totalMs: number;
  plays: number;
  /** Aralıkta dinlenen FARKLI sanatçı sayısı. */
  artists: number;
  topArtists: TopRow[];
  topTracks: TopRow[];
}

/**
 * Liste kapakları: her listenin ilk 4 FARKLI kapağı (2×2 mozaik). Tek sorgu —
 * liste başına ayrı sorgu atmak kütüphane açılışını yavaşlatırdı.
 */
export async function playlistCovers(): Promise<Record<string, string[]>> {
  const db = await getDb();
  const rows = await db.select<{ playlist_id: string; thumbnail: string }[]>(
    `SELECT pt.playlist_id, t.thumbnail
       FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id
      WHERE pt.deleted = 0 AND t.thumbnail IS NOT NULL AND t.thumbnail <> ''
      ORDER BY pt.playlist_id, pt.position`
  );
  const out: Record<string, string[]> = {};
  for (const r of rows) {
    const list = (out[r.playlist_id] ??= []);
    if (list.length < 4 && !list.includes(r.thumbnail)) list.push(r.thumbnail);
  }
  return out;
}

export async function statsFor(days: number): Promise<RangeStats> {
  const db = await getDb();
  const since = Date.now() - days * 24 * 3600 * 1000;
  const [tot, art, trk, distinct] = await Promise.all([
    db.select<{ ms: number; c: number }[]>(
      `SELECT COALESCE(SUM(ms_played),0) AS ms, COUNT(*) AS c FROM play_history WHERE played_at >= $1`,
      [since]
    ),
    db.select<TopRow[]>(
      `SELECT t.artist AS name, COUNT(*) AS plays, SUM(h.ms_played) AS ms
         FROM play_history h JOIN tracks t ON t.id = h.track_id
        WHERE h.played_at >= $1 AND t.artist <> ''
        GROUP BY t.artist ORDER BY ms DESC LIMIT 10`,
      [since]
    ),
    db.select<TopRow[]>(
      `SELECT t.title AS name, t.artist AS artist, COUNT(*) AS plays, SUM(h.ms_played) AS ms
         FROM play_history h JOIN tracks t ON t.id = h.track_id
        WHERE h.played_at >= $1
        GROUP BY t.id ORDER BY plays DESC, ms DESC LIMIT 10`,
      [since]
    ),
    db.select<{ c: number }[]>(
      `SELECT COUNT(DISTINCT t.artist) AS c
         FROM play_history h JOIN tracks t ON t.id = h.track_id
        WHERE h.played_at >= $1 AND t.artist <> ''`,
      [since]
    ),
  ]);
  return {
    totalMs: tot[0]?.ms ?? 0,
    plays: tot[0]?.c ?? 0,
    artists: distinct[0]?.c ?? 0,
    topArtists: art,
    topTracks: trk,
  };
}
