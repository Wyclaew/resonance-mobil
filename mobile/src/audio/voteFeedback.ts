import { Vibration } from "react-native";

import * as Extractor from "../../modules/resonance-extractor";
import { t } from "../lib/i18n.mobile";
import { cooldownRemaining } from "../lib/karma";
import { getTrackKarma } from "../lib/playlists";
import { voteCurrent } from "../lib/vote";
import { usePlayerStore } from "../store/usePlayerStore";

/**
 * Kilit ekranı / bildirim oyu. `voteCurrent`'ı (kopya dosya, düzenlenmez) sarar.
 *
 * ⛔ BUG'DI: oy reddedilince de (bekleme süresi, listesiz şarkı) aynı titreşim
 * geliyordu; kullanıcı oyunun sayıldığını sanıyordu. Artık sonuç hem titreşimden hem
 * bildirimdeki sanatçı satırından okunur. Kartı sistem çizdiği için özel animasyon yok.
 */
const OK_VIBRATION_MS = 35;
/** Bekle, titre, bekle, titre: "kabul edilmedi" tek vuruştan ayırt edilsin. */
const REJECT_PATTERN = [0, 25, 90, 25];

function vibrate(pattern: number | number[]): void {
  try {
    Vibration.vibrate(pattern);
  } catch {
    /* titreşim yoksa önemli değil */
  }
}

export async function voteFromNotification(dir: 1 | -1): Promise<void> {
  const item = usePlayerStore.getState().current;
  if (!item) return;
  const reject = (note: string) => {
    vibrate(REJECT_PATTERN);
    Extractor.setVoteState(item.uid, null, note);
  };
  if (!item.playlistId) return reject(t("m.vote.notVotable"));
  let calls = 0;
  const res = await voteCurrent(dir, () => {
    // İlk çağrı oyun kendisi, sonrakiler uygulama içindeki "geri al".
    if (++calls > 1) Extractor.setVoteState(item.uid, 0, null);
  });
  if (res.ok) {
    vibrate(OK_VIBRATION_MS);
    Extractor.setVoteState(item.uid, dir, t(dir > 0 ? "m.vote.up" : "m.vote.down"));
    return;
  }
  const left = await getTrackKarma(item.playlistId, item.id)
    .then((k) => cooldownRemaining(k.lastVoteAt))
    .catch(() => 0);
  reject(left > 0 ? t("m.vote.cooldown", { mins: Math.ceil(left / 60_000) }) : t("m.vote.failed"));
}
