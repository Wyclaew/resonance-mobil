// Veritabanı dosyasını değiştirme — SAF mantık (dosya işlemleri dışarıdan verilir,
// test/db.test.mjs gerçek dosyalarla dener).
//
// Sıra: eski dosya kenara (`OLD`), aday yerine. Her adım tek bir yeniden
// adlandırma; süreç arada ölürse `recoverInterruptedSwap` açılışta toparlar.

export const DB_NAME = "resonance.db";
export const OLD_NAME = "resonance-old.db";
/** Geri yüklenecek kopya burada denetlenir ve yükseltilir. */
export const CANDIDATE_NAME = "resonance-restore.db";

/** Veritabanı klasöründeki dosya işlemleri (hepsi eşzamanlı ve aynı klasörde). */
export interface DbFiles {
  /** Yoksa null. */
  size(name: string): number | null;
  rename(from: string, to: string): void;
  /** Yoksa sessiz. */
  remove(name: string): void;
}

/** Dosyayı `-wal` / `-shm` artıklarıyla birlikte siler. */
export function removeDbFile(files: DbFiles, name: string): void {
  for (const suffix of ["", "-wal", "-shm"]) files.remove(name + suffix);
}

/** Adayı yerine koyar. Veritabanı KAPALI olmalı. */
export function swapIn(files: DbFiles): void {
  if (files.size(CANDIDATE_NAME) === null) throw new Error("geri yüklenecek dosya hazır değil");
  // Kapanışta boşalmamış WAL = ana dosyaya geçmemiş veri; onu silmek son
  // işlemleri kaybettirir, adayın yanında bırakmak adayı bozar.
  if ((files.size(`${DB_NAME}-wal`) ?? 0) > 0) throw new Error("veritabanı kapatılamadı (WAL boşalmadı)");
  files.remove(`${DB_NAME}-wal`);
  files.remove(`${DB_NAME}-shm`);
  removeDbFile(files, OLD_NAME);
  files.rename(DB_NAME, OLD_NAME);
  files.rename(CANDIDATE_NAME, DB_NAME);
}

/** Eski dosyayı geri koyar (aday açılamadı ya da değişim yarıda kaldı). */
export function undoSwap(files: DbFiles): void {
  if (files.size(OLD_NAME) === null) return;
  removeDbFile(files, DB_NAME);
  files.rename(OLD_NAME, DB_NAME);
}

/**
 * Açılışta: önceki değişim yarıda kaldıysa toparla. Yapılmasaydı eksik dosyanın
 * yerine BOŞ veritabanı açılırdı.
 */
export function recoverInterruptedSwap(files: DbFiles): void {
  if (files.size(OLD_NAME) === null) return;
  if (files.size(DB_NAME) === null) undoSwap(files);
  else removeDbFile(files, OLD_NAME); // aday yerleşmiş, yalnız temizlik kalmış
}
