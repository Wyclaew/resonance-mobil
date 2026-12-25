// İlk senkron yönleri ve "Onar" — motorun yıkıcı/sessiz yollarını güvenli saran katman.
import { backupDb, restoreBackup } from "./dbBackup";
import { t } from "./i18n.mobile";
import { firstSyncPullReplace, firstSyncPushAll, repairSync, stopSync, syncHealth } from "./sync/engine";
import { quietSync, rememberSyncOwner, syncOutcome, waitSyncIdle } from "./syncControl";

/** "Buluttan al"ın yerelde sildiği kullanıcı verisi (`firstSyncPullReplace`). */
const USER_TABLES = new Set(["playlists", "playlist_tracks", "votes", "play_history"]);

/** "Bu cihaz kaynak": yıkıcı değil; yedek alınamazsa yalnız kayda geçer. */
export async function pushToCloud(): Promise<void> {
  await backupDb().catch((e) => console.warn("[backup] ilk senkron öncesi yedek alınamadı:", e));
  await waitSyncIdle();
  await firstSyncPushAll();
  const error = await syncOutcome();
  if (error) throw new Error(error);
  await rememberSyncOwner();
}

/**
 * "Buluttan al". ⛔ BUG'DI: yedek hatası yutuluyor, çevrimdışıyken yerel veri
 * silinip "Senkron kuruldu" deniyordu. Artık: bulut okunabiliyor mu → yedek →
 * değiştir → sonucu oku; başarısızsa az önceki yedek geri gelir.
 */
export async function pullFromCloud(): Promise<void> {
  const cloud = await syncHealth();
  if (cloud.some((r) => r.cloud === null)) throw new Error(t("m.account.cloudUnreachable"));
  if (cloud.every((r) => !USER_TABLES.has(r.table) || r.cloud === 0)) throw new Error(t("m.account.cloudEmpty"));

  let backup: string;
  try {
    backup = await backupDb();
  } catch (e) {
    console.error("[backup] buluttan almadan önce yedek alınamadı:", e);
    throw new Error(t("m.account.backupFailed"));
  }
  await quietSync();

  let error: string | null;
  try {
    await firstSyncPullReplace();
    error = await syncOutcome();
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  if (!error) return rememberSyncOwner();

  // Yön hâlâ seçilmedi → geri yüklemeden sonra senkron kendiliğinden başlamasın.
  stopSync();
  await restoreBackup(decodeURIComponent(backup.split("/").pop() ?? ""), { safetyCopy: false });
  throw new Error(t("m.account.pullFailed", { error }));
}

/** İki yönde tam tur. Döner: sayısı tutmayan tablo adedi; hata olursa fırlar. */
export async function repairAndCount(): Promise<number> {
  // Tur sürerken `repairSync` sessizce sıradan bir ek tura düşüyor.
  await waitSyncIdle();
  await repairSync();
  const error = await syncOutcome();
  if (error) throw new Error(error);
  return (await syncHealth()).filter((r) => r.cloud !== null && r.cloud !== r.local).length;
}
