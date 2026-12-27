import * as Extractor from "../../modules/resonance-extractor";

/**
 * Müzik çalmıyorken işlemciyi uyanık tutan TEK kilidin ortak kullanımı.
 * ⛔ BUG'DI: yerel kilit tek ve son isteğin süresini alıyor; indirme (5 dk) ile bağlantı
 * bekleme (10 dk) birbirinin süresini kısaltıyordu. Artık en geç bitecek istek geçerli.
 */
export type CpuReason = "load" | "offline" | "download";

const until = new Map<CpuReason, number>();

function apply(): void {
  const now = Date.now();
  let last = 0;
  for (const at of until.values()) last = Math.max(last, at);
  Extractor.holdCpu(Math.max(0, last - now));
}

export function holdCpu(reason: CpuReason, ms: number): void {
  until.set(reason, Date.now() + ms);
  apply();
}

export function releaseCpu(reason: CpuReason): void {
  if (until.delete(reason)) apply();
}
