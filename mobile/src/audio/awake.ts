import { AppRegistry } from "react-native";

import * as Extractor from "../../modules/resonance-extractor";

/**
 * ⭐ ARKA PLANDA JS ZAMANLAYICILARI. React Native, uygulama arka plandayken etkin bir
 * "headless" görev yoksa `setTimeout`/`setInterval`'i DURDURUR (`JavaTimerManager.doFrame`).
 * Takılma bekçisi, ağ zaman aşımları ve "bağlantı gelince sürdür" bu yüzden ekran
 * kapalıyken çalışmıyordu.
 *
 * Görev yalnız bir iş varken açık tutulur: açıkken her karede bir geri çağrı üretir.
 * Pil etkisi ÖLÇÜLMEDİ; boştayken kapalı olması bu yüzden şart.
 */
const TASK_KEY = "ResonanceAwake";

export type AwakeReason = "playback" | "download";

const holders = new Set<AwakeReason>();
let starting = false;
let finish: (() => void) | null = null;

/** index.js'te, arayüzden önce bir kez. */
export function registerAwakeTask(): void {
  AppRegistry.registerHeadlessTask(TASK_KEY, () => async () => {
    starting = false;
    if (!holders.size) return;
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    finish = null;
    // Biterken yeniden istendiyse boşluk kalmasın.
    if (holders.size) start();
  });
}

function start(): void {
  if (starting || finish) return;
  starting = Extractor.startHeadlessTask(TASK_KEY);
}

export function holdAwake(reason: AwakeReason, on: boolean): void {
  if (on === holders.has(reason)) return;
  if (on) {
    holders.add(reason);
    start();
    return;
  }
  holders.delete(reason);
  if (!holders.size) finish?.();
}
