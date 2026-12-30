import { AppState } from "react-native";

import * as Extractor from "../../modules/resonance-extractor";
import { bootData, bootPlayer } from "../lib/boot";
import { useDownloadStore } from "../store/useDownloadStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { wantsPlayback } from "./intent";
import { canRecover, playingAgeMs } from "./playingMark";

const LAST_KEY = "resonance.recoveredAt";

const uiOpen = () => AppState.currentState === "active";

/**
 * ⭐ Süreç çalarken öldüyse (çökme, telefonun arka plan temizliği) sistem çalma servisini
 * yeniden başlatır; müzik kaldığı saniyeden sürer. Sürdürecek bir şey yoksa servis kapanır.
 * ⛔ BUG'DI (ölçüldü): müzik bir daha gelmiyor, boş bir bildirim kalıyordu.
 */
export async function recoverPlayback(): Promise<void> {
  // Olağan açılış: çalma başlayınca servis zaten bu yoldan geçer.
  if (Extractor.hasPlayRequest()) return playFromHeadset();
  if (wantsPlayback() || uiOpen()) {
    await bootPlayer();
    // Arayüz açılırken basılan "oynat" tuşu kaybolmasın.
    if (Extractor.hasPlayRequest()) await playFromHeadset();
    return;
  }
  await bootData();
  if (wantsPlayback() || uiOpen()) return;
  const age = playingAgeMs();
  const last = Number(localStorage.getItem(LAST_KEY) ?? 0);
  if (age === null || !canRecover(age, Date.now() - last)) {
    Extractor.stopIdleService();
    return;
  }
  localStorage.setItem(LAST_KEY, String(Date.now()));
  await bootPlayer();
  await useDownloadStore.getState().refresh(); // ağ yoksa ilerideki indirilmiş şarkı bulunsun
  const { current, toggle } = usePlayerStore.getState();
  if (!current || wantsPlayback()) return;
  console.log(`[audio] süreç çalarken kapanmış (${Math.round(age / 1000)} sn önce) — sürdürülüyor: ${current.title}`);
  await toggle();
}

/** Uygulama kapalıyken kulaklıktan "oynat": kullanıcı istedi, işaretin yaşına bakılmaz. */
async function playFromHeadset(): Promise<void> {
  await bootPlayer();
  await useDownloadStore.getState().refresh();
  const { current, toggle } = usePlayerStore.getState();
  // İstek açılış BİTİNCE alınır: bu arada duraklat tuşuna basıldıysa müzik başlamaz.
  const asked = Extractor.takePlayRequest();
  if (wantsPlayback()) return;
  if (!asked || !current) {
    Extractor.dropStartNotification();
    return;
  }
  console.log(`[audio] kulaklıktan sürdürülüyor: ${current.title}`);
  await toggle();
}
