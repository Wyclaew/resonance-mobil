import type { RepeatMode } from "../types";

/** Kuyruğun SAF kuralları (store'suz, ağsız) — `test/queue.test.mjs` dener. */

/**
 * Karma ağırlıklı karıştırma — masaüstüyle AYNI formül: ağırlık = 1 + karma*0.6
 * (taban 0.12), sıra anahtarı `-ln(rastgele)/ağırlık`. Yüksek karma SIK ama
 * garanti değil; downvote'lu parça listede kalır, arkaya düşer.
 */
export function weightedShuffle<T extends { karma?: number }>(tracks: T[]): T[] {
  return tracks
    .map((t) => ({ t, key: -Math.log(Math.random() || 1e-9) / Math.max(0.12, 1 + (t.karma ?? 0) * 0.6) }))
    .sort((a, b) => a.key - b.key)
    .map((x) => x.t);
}

/** Arka arkaya AYNI sanatçı gelmesin (masaüstü `spreadByArtist`). */
export function spreadByArtist<T extends { artist: string }>(items: T[]): T[] {
  const out = [...items];
  for (let i = 1; i < out.length; i++) {
    if (out[i].artist && out[i].artist === out[i - 1].artist) {
      let j = i + 1;
      while (j < out.length && out[j].artist === out[i - 1].artist) j++;
      if (j < out.length) [out[i], out[j]] = [out[j], out[i]];
    }
  }
  return out;
}

export interface EndOfQueue {
  length: number;
  index: number;
  repeat: RepeatMode;
  radioActive: boolean;
  /** Ayarlar → "liste bitince". */
  behavior: string;
  recsAllowed: boolean;
}

/** Sıradaki ne? `wrap` = tekrar-tümü başa döndü (karışıkta yeniden karıştırılır). */
export function decideNext(q: EndOfQueue): { index: number } | "wrap" | "refill" | "stop" {
  if (!q.length) return "stop";
  if (q.index + 1 < q.length) return { index: q.index + 1 };
  if (q.repeat === "all") return "wrap";
  if (q.radioActive) return "refill";
  if (q.behavior === "repeat") return { index: 0 };
  if (q.behavior === "recommend" && q.recsAllowed) return "refill";
  return "stop";
}
