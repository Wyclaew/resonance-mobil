import { installAutoAdvance } from "../audio/autoAdvance";
import { installKeepAlive } from "../audio/keepAlive";
import { setupAudio } from "../audio/player";
import { installPresence } from "../audio/presence";
import { installPlaybackState } from "../store/usePlayback";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSettingsStore } from "../store/useSettingsStore";
import { getDb } from "./db";
import { initDeviceId } from "./device";
import { loadMobileSettings } from "./mobileSettings";
import { hydrateLocalStorage, installWebShims } from "./webShims";

/**
 * Açılışın arayüzden BAĞIMSIZ kısmı. Kök düzen de, arayüz hiç açılmadan yeniden doğan
 * çalma servisi de buradan geçer; aynı süreçte iki kez koşmaz.
 * ⛔ BUG'DI (ölçüldü): bu adımlar yalnız kök düzendeydi. Süreç ölüp servis yeniden
 * başlayınca kuyruk hiç yüklenmiyor, oynat tuşu "player_not_initialized" ile düşüyordu.
 */
function once(job: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  return () => {
    if (!running) {
      running = job();
      // Başarısız açılış saklanmaz: "tekrar dene" baştan koşsun.
      running.catch(() => (running = null));
    }
    return running;
  };
}

/** Tarayıcı taklitleri, cihaz kimliği, veritabanı, ayarlar. Sıra önemli (bkz. `_layout.tsx`). */
export const bootData = once(async () => {
  installWebShims();
  // Birbirinden bağımsız adımlar paralel; ayarlar veritabanını bekler.
  await Promise.all([hydrateLocalStorage(), initDeviceId(), getDb()]);
  await Promise.all([useSettingsStore.getState().load(), loadMobileSettings()]);
});

/** Ses motoru, olay dinleyicileri ve kaldığın kuyruk (duraklatılmış). */
export const bootPlayer = once(async () => {
  await bootData();
  await setupAudio();
  installPlaybackState();
  installAutoAdvance();
  installKeepAlive();
  installPresence();
  usePlayerStore.getState().restore();
});
