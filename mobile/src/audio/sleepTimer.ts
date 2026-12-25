import { DeviceEventEmitter } from "react-native";
import { create } from "zustand";

import * as Extractor from "../../modules/resonance-extractor";
import { useSettingsStore } from "../store/useSettingsStore";
import { setWantPlaying } from "./intent";

/**
 * Uyku zamanlayıcı — masaüstünde de var, mobilde daha da gerekli (telefon
 * yastıkta unutulur, sabaha kadar veri/pil yakar).
 *
 * İki kip (masaüstüyle aynı, biri diğerini iptal eder):
 *  - süre: dolunca ses KADEMELİ kısılır (`sleepFadeSeconds`), sonra duraklatılır;
 *  - "şarkı bitince dur": sıradaki hazırlanmaz, kuyruk bitince durur
 *    (autoAdvance.ts).
 *
 * ⛔ BUG'DI: süre JS `setTimeout` ile sayılıyordu; ekran kilitliyken zamanlayıcılar
 * durduğu için müzik sabaha kadar çalıyordu. Sayım, kısma ve duraklatma artık çalma
 * servisinde (patches/ → `MusicService.setSleepTimer`); burası yalnız durumu gösterir.
 */
interface SleepState {
  /** Bitiş zamanı (epoch ms) — yoksa kapalı. */
  endsAt: number | null;
  afterTrack: boolean;
  setMinutes: (minutes: number | null) => void;
  setAfterTrack: (on: boolean) => void;
}

export const useSleepTimer = create<SleepState>((set) => ({
  endsAt: null,
  afterTrack: false,

  setMinutes: (minutes) => {
    const ms = (minutes ?? 0) * 60_000;
    const fadeMs = Math.max(0, useSettingsStore.getState().sleepFadeSeconds || 0) * 1000;
    const armed = Extractor.setSleepTimer(ms, fadeMs);
    if (!ms) {
      set({ endsAt: null });
      return;
    }
    if (!armed) console.error("[uyku] çalma servisi yok — zamanlayıcı kurulamadı");
    set({ endsAt: armed ? Date.now() + ms : null, afterTrack: false });
  },

  setAfterTrack: (on) => {
    Extractor.setSleepTimer(0, 0);
    set({ afterTrack: on, endsAt: null });
  },
}));

DeviceEventEmitter.addListener(Extractor.SLEEP_FINISHED_EVENT, () => {
  console.log("[uyku] süre doldu — duraklatıldı");
  setWantPlaying(false);
  useSleepTimer.setState({ endsAt: null });
});
