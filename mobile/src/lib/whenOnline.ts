import * as Network from "expo-network";

import * as Extractor from "../../modules/resonance-extractor";

const RETRY_MS = 20_000;
/**
 * Müzik çalmadığı için ExoPlayer'ın uyanık kilidi yok; işlemci en çok bu kadar uyanık tutulur.
 * Sonrasında yoklama biter, yalnız ağ olayı dinlenir.
 */
const ACTIVE_WAIT_MS = 10 * 60_000;
/** Son denemeden bu kadar sonra gelen bekleme yeni bir kopuştur, süre baştan sayılır. */
const SAME_OUTAGE_MS = 90_000;
/** Bağlantı "var" dendiği anda DNS henüz hazır olmayabiliyor. */
const SETTLE_MS = 1500;

let sub: { remove: () => void } | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const waiters: (() => void)[] = [];
let outageStart = 0;
let lastFire = 0;

/**
 * Bağlantı gelince (ya da en geç 20 sn sonra) bekleyen işleri bir kez çalıştır.
 * ⛔ BUG'DI: tek geri çağrı tutuluyordu — aynı anda iki iş beklerse (çalan parça +
 * radyo beslemesi) ikincisi birincisini SİLİYOR, bağlantı gelince şarkı hiç
 * sürmüyordu. Artık bekleyenler listede.
 */
export function whenOnline(fn: () => void): void {
  waiters.push(fn);
  if (sub || timer) return;
  const now = Date.now();
  if (now - lastFire > SAME_OUTAGE_MS) outageStart = now;
  // ⛔ BUG'DI: her 20 sn'lik deneme kilidi 10 dk daha uzatıyordu; gece boyu çevrimdışı
  // telefon hiç uyumuyordu.
  const left = ACTIVE_WAIT_MS - (now - outageStart);
  if (left > 0) Extractor.holdCpu(left);
  sub = Network.addNetworkStateListener((st) => {
    if (st.isConnected && st.isInternetReachable !== false) fire(SETTLE_MS);
  });
  // Ağ durumu değişmeden de düzelebilir (Wi-Fi bağlı ama DNS/internet yoktu);
  // hâlâ yoksa hata yolu yeniden bekletir.
  if (left > 0) timer = setTimeout(() => fire(0), RETRY_MS);
}

function fire(delay: number): void {
  sub?.remove();
  sub = null;
  if (timer) clearTimeout(timer);
  timer = null;
  lastFire = Date.now();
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
