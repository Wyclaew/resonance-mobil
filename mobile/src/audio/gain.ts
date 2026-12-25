import { getDb } from "../lib/db";
import { gainForTrack, gainFrom } from "../lib/loudness";
import { useSettingsStore } from "../store/useSettingsStore";
import type { Track } from "../types";

/**
 * ⭐ SES EŞİTLEME KAZANCI (masaüstündeki `loudness.ts`, aynı −14 LUFS hedefi).
 *
 * ⛔ BUG'DI: kazanç parça BAŞLADIKTAN sonra uygulanıyordu; boşluksuz geçişte ve geç gelen
 * ölçümde ses şarkının içinde sıçrıyordu. Artık parça track-player'a kazancıyla birlikte
 * verilir ve şarkı ortasında DEĞİŞMEZ. Ölçüm yetişmezse kullanıcının kendi parçalarının
 * ortancası kullanılır: tipik bir YouTube parçası için 1'den çok daha yakın tahmin.
 */
const GAIN_WAIT_MS = 800;
/** Ortanca için okunan en yeni ölçüm sayısı. */
const MEDIAN_SAMPLE = 300;

type GainTrack = Pick<Track, "id" | "source" | "sourceId">;

/** YouTube tepe değeri vermiyor ve çıkış 1'i aşamıyor: yalnız kısılır. */
const clamp = (g: number) => Math.min(1, g);

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

async function typicalGain(): Promise<number> {
  try {
    const db = await getDb();
    const rows = await db.select<{ lufs: number; peak_db: number }[]>(
      `SELECT lufs, peak_db FROM track_loudness ORDER BY measured_at DESC LIMIT ${MEDIAN_SAMPLE}`
    );
    return median(rows.map((r) => clamp(gainFrom({ lufs: r.lufs, peakDb: r.peak_db })))) ?? 1;
  } catch {
    return 1;
  }
}

async function hasMeasurement(trackId: string): Promise<boolean> {
  try {
    const db = await getDb();
    const rows = await db.select<{ n: number }[]>(
      `SELECT COUNT(*) AS n FROM track_loudness WHERE track_id = $1`,
      [trackId]
    );
    return (rows[0]?.n ?? 0) > 0;
  } catch {
    return false;
  }
}

/** `gainForTrack` ölçemeyince de 1 döndürüyor; gerçek 1 ile karışmasın → null. */
async function measured(track: GainTrack): Promise<number | null> {
  const g = await gainForTrack(track.id, track.sourceId);
  return g !== 1 || (await hasMeasurement(track.id)) ? clamp(g) : null;
}

/**
 * Ölçümü HEMEN başlatır (adres çözümüyle paralel); dönen işlev sonucu en çok
 * {@link GAIN_WAIT_MS} bekleyip kesin kazancı verir.
 */
export function startGain(track: GainTrack): () => Promise<number> {
  if (!useSettingsStore.getState().normalizeVolume || track.source === "local") return async () => 1;
  const pending = measured(track).catch(() => null);
  return async () => {
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), GAIN_WAIT_MS));
    return (await Promise.race([pending, timeout])) ?? (await typicalGain());
  };
}
