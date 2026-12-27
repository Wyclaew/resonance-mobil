import type { Track } from "../types";
import { isBlocked, loadBlockedArtists } from "./blocked";
import { cachedTracks } from "./downloads";
import { artistGraph, loadGraph } from "./graph";
import { buildRanker, effectiveArtist, songCore, tasteArtist, weightedOrder } from "./learning";
import { loadRecBlocks } from "./recBlocks";
import { buildSignals, dislikedCores, type Recommendation } from "./recommender";
import { newSeed } from "./shuffle";

const PER_ARTIST = 2;

/**
 * AĞ YOKKEN KEŞFET: telefonda hazır duran şarkılardan (indirilenler ve çalarken inenler)
 * aynı zevk sıralamasıyla karışım; masaüstündeki `offlineMix` ile aynı kural. Öneri
 * geçmişine yazılmaz: bunlar zaten bilinen şarkılar.
 */
export async function offlineMix(limit: number, halfLifeDays: number): Promise<Recommendation[]> {
  const files = (await cachedTracks()).filter((r) => r.source !== "local" && r.title);
  if (!files.length) return [];
  const [signals, disliked, blocks] = await Promise.all([
    buildSignals(halfLifeDays),
    dislikedCores(),
    loadRecBlocks(Date.now()),
    loadBlockedArtists(),
    loadGraph(),
  ] as const);
  const rank = buildRanker(signals, artistGraph()).weight;
  const usable = files.filter((r) => !isBlocked(r.artist) && !isBlocked(effectiveArtist(r)));
  const taken = new Set<string>([...disliked, ...blocks.snoozed.keys()]);
  const perArtist = new Map<string, number>();
  const out: Recommendation[] = [];
  for (const r of weightedOrder(usable, newSeed(), (x) => x.id, (x) => rank(tasteArtist(x.title, x.artist)))) {
    if (out.length >= limit) break;
    const core = songCore(r.title, r.artist);
    const artist = tasteArtist(r.title, r.artist);
    const count = perArtist.get(artist) ?? 0;
    if (taken.has(core) || count >= PER_ARTIST) continue;
    taken.add(core);
    perArtist.set(artist, count + 1);
    const { bytes: _bytes, downloaded: _downloaded, ...track } = r;
    out.push({ ...(track as Track), recSource: "library", reason: { key: "rec.offline" } });
  }
  return out;
}
