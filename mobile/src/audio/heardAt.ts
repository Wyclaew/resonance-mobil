/**
 * Kuyruktaki öğe BU telefonda en son ne zaman çaldı? İlerleme olayı yalnız ses çalarken gelir.
 * Dinleme bu saatle yazılır: gece duraklatılıp sabah geçilen şarkı sabahın dinlemesi değildir.
 */
let last: { uid: string; at: number } | null = null;

export function noteHeard(uid: string, at: number = Date.now()): void {
  last = { uid, at };
}

/** Burada hiç çalmadıysa (başka cihazdan devralındı, henüz ses gelmedi) `null`. */
export const heardAt = (uid: string): number | null => (last?.uid === uid ? last.at : null);
