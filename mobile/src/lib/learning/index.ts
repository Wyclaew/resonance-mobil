// ⚠️ MASAÜSTÜNDEN KOPYALANDI — mobil tarafta DÜZENLEME.
// Kaynak: Resonance/src/lib/learning/index.ts  ·  Yeniden kopyala: python3 scripts/sync-core.py
/**
 * ⭐ ORTAK ÖĞRENME ÇEKİRDEĞİ — masaüstü ve mobil AYNI dosyaları kullanır.
 *
 * Saf TypeScript: veritabanı, ağ, saat ve rastgelelik yok; hepsi girdi.
 * Tanım `docs/LEARNING.md`, ortak örnekler `tests/fixtures/learning/`.
 * Sonucu değiştiren her düzenlemede LEARNING_VERSION artar ve örnekler
 * yeniden üretilir.
 */
export const LEARNING_VERSION = 2;

export * from "./identity";
export * from "./listen";
export * from "./signals";
export * from "./rank";
export * from "./order";
export * from "./repeat";
export * from "./listTaste";
export * from "./mood";
