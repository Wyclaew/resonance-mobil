import { holdAwake } from "./awake";
import { markPlaying } from "./playingMark";

/**
 * Kullanıcının ÇALMA NİYETİ: çalsın mı? Tek kaynak; motor, bekçi, uyku ve kuyruk okur.
 * (Eskiden `keepAlive.ts` içindeydi ve `player.ts` ile daire oluşturuyordu.)
 */
let wantPlaying = false;
let pauses = 0;

/** Kullanıcı (ya da uyku zamanlayıcısı) bilerek duraklattı / çalmaya başlattı. */
export function setWantPlaying(v: boolean): void {
  if (!v) pauses++;
  apply(v);
}

/** Sistem duraklattı (kulaklık, ses odağı). Süren yüklemeyi iptal ettirmez. */
export function noteSystemPause(): void {
  apply(false);
}

function apply(v: boolean): void {
  wantPlaying = v;
  holdAwake("playback", v);
  markPlaying(v);
}

export function wantsPlayback(): boolean {
  return wantPlaying;
}

/**
 * Bilinçli duraklatma sayacı. Yükleme sürerken (adres ~2-3 sn çözülür) değiştiyse parça
 * hazır olunca ÇALMAYA BAŞLAMAZ; yoksa duraklat tuşu ya da uyku boşa giderdi.
 */
export const pauseCount = (): number => pauses;
