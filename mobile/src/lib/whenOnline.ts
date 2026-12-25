import * as Network from "expo-network";

import * as Extractor from "../../modules/resonance-extractor";

/** Ağ beklenirken müzik çalmadığı için ExoPlayer'ın uyanık kilidi yok; en çok bu kadar tut. */
const CPU_HOLD_MS = 10 * 60_000;
const RETRY_MS = 20_000;
/** Bağlantı "var" dendiği anda DNS henüz hazır olmayabiliyor. */
const SETTLE_MS = 1500;

let sub: { remove: () => void } | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const waiters: (() => void)[] = [];

/**
 * Bağlantı gelince (ya da en geç 20 sn sonra) bekleyen işleri bir kez çalıştır.
 * ⛔ BUG'DI: tek geri çağrı tutuluyordu — aynı anda iki iş beklerse (çalan parça +
 * radyo beslemesi) ikincisi birincisini SİLİYOR, bağlantı gelince şarkı hiç
 * sürmüyordu. Artık bekleyenler listede.
 */
export function whenOnline(fn: () => void): void {
  waiters.push(fn);
  if (sub || timer) return;
  Extractor.holdCpu(CPU_HOLD_MS);
  sub = Network.addNetworkStateListener((st) => {
    if (st.isConnected && st.isInternetReachable !== false) fire(SETTLE_MS);
  });
  // Ağ durumu değişmeden de düzelebilir (Wi-Fi bağlı ama DNS/internet yoktu);
  // hâlâ yoksa hata yolu yeniden bekletir.
  timer = setTimeout(() => fire(0), RETRY_MS);
}

function fire(delay: number): void {
  sub?.remove();
  sub = null;
  if (timer) clearTimeout(timer);
  timer = null;
  const fns = waiters.splice(0);
  setTimeout(() => {
    for (const f of fns) {
      try {
        f();
      } catch (e) {
        console.warn("[player] bağlantı sonrası iş başarısız:", e);
      }
    }
  }, delay);
}
