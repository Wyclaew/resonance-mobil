/**
 * ⛔ "Kaynak bitti" ≠ "şarkı bitti" (masaüstü v1.8.5-1.8.6 dersi): akış koparsa oynatıcı
 * dosyanın sonuna gelmiş gibi davranır. Bitiş, konum süreye yakınsa gerçektir.
 */
/** Bitişi gerçek saymak için gereken yakınlık (saniye). */
const END_TOLERANCE = 6;
/** Aynı öğede en fazla bu kadar "erken bitti → yeniden bağlan" (sonsuz döngü olmasın). */
const MAX_RESUMES = 3;

const resumes = new Map<string, number>();

/** `true` → aynı parçaya kaldığı saniyeden yeniden bağlanılmalı. */
export function shouldResume(uid: string, position: number, duration: number): boolean {
  if (!(duration > 0) || position >= duration - END_TOLERANCE) return false;
  const n = (resumes.get(uid) ?? 0) + 1;
  resumes.set(uid, n);
  return n <= MAX_RESUMES;
}
