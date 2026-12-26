import { getMobileSettings } from "./mobileSettings";
import { getPlaylistStyle, hasStyle, isRealPlaylist } from "./playlistProfile";
import { playlistRecommendations, recommendFor } from "./playlistRadio";
import { getRecommendations, type Recommendation, type RecommendOpts } from "./recommender";

/**
 * Telefonun tek eki "listeye özel öneri" ayarı. Neyin nasıl önerileceği, ertelenen ve
 * engellenen şarkılar burada DEĞİL, ortak motorda (`playlistRadio.ts`, `recBlocks.ts`).
 */
export async function recommendInPlayer(opts: RecommendOpts): Promise<Recommendation[]> {
  if (!isRealPlaylist(opts.playlistId)) return getRecommendations(opts);
  // Tarz atanmış liste ayardan bağımsız kendi tarzında kalır.
  const listRadio = getMobileSettings().playlistRadio || hasStyle(getPlaylistStyle(opts.playlistId));
  return listRadio ? recommendFor(opts) : getRecommendations(opts);
}

/** Liste sayfasındaki "bu listeye önerilenler": aynı kaynak; geçmişe yazmaz, genel motora düşmez. */
export function suggestForPlaylist(playlistId: string, excludeIds: Set<string>, limit: number): Promise<Recommendation[]> {
  return playlistRecommendations({ playlistId, excludeIds, limit, useYouTube: true, useLibrary: false, halfLifeDays: 30 });
}
