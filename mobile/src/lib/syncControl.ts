// Senkron motorunun (kopya, DÜZENLENMEZ) çevresindeki mobil denetimler: turun
// gerçekten bittiğini beklemek, sonucunu okumak, hesap değişimini fark etmek.
import { t } from "./i18n.mobile";
import { getUserId } from "./sync/client";
import { syncUrl } from "./sync/config";
import { getSyncState, hasSyncedBefore, SCHEMA_OUTDATED, startSync, stopSync } from "./sync/engine";

const SETTLE_MS = 400;
const QUIET_WAIT_MS = 30_000;
/** Büyük kütüphanede ilk tur dakikalar sürebilir. */
const OUTCOME_WAIT_MS = 10 * 60_000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** `lastError`'ı okunur metne çevirir (şema eskiyse ne yapılacağını söyler). */
export function syncErrorText(raw: string): string {
  return raw.startsWith(SCHEMA_OUTDATED) ? t("sync.schemaOutdated") + raw.slice(SCHEMA_OUTDATED.length) : raw;
}

/** Süren tur bitene kadar bekler; süre dolarsa false. */
export async function waitSyncIdle(maxMs: number = OUTCOME_WAIT_MS): Promise<boolean> {
  const deadline = Date.now() + maxMs;
  while (getSyncState().status === "syncing") {
    if (Date.now() > deadline) return false;
    await sleep(SETTLE_MS);
  }
  return true;
}

/**
 * Son turun GERÇEK sonucu: null = başarılı, yoksa hata metni. `syncNow` hata
 * fırlatmıyor, yalnız duruma yazıyor — sonuç okunmadan "tamam" denemez.
 */
export async function syncOutcome(): Promise<string | null> {
  if (!(await waitSyncIdle())) return t("m.sync.busy");
  const { status, lastError } = getSyncState();
  if (status === "idle") return null;
  return lastError ? syncErrorText(lastError) : t("profile.notSignedIn");
}

/**
 * Senkronu durdurur ve süren turun GERÇEKTEN bitmesini bekler. Yarım bir tur
 * dosya değişiminden sonra sürseydi, eski veriye ait su terazisini geri yüklenen
 * veritabanına yazar ve aradaki satırlar atlanırdı.
 */
export async function quietSync(): Promise<void> {
  const deadline = Date.now() + QUIET_WAIT_MS;
  while (Date.now() < deadline) {
    if (!(await waitSyncIdle(QUIET_WAIT_MS))) break;
    // `stopSync` durumu "off" yapar; tur sırasında istenen ek tur hemen başlayabilir.
    stopSync();
    await sleep(SETTLE_MS);
    if (getSyncState().status !== "syncing") return;
  }
  throw new Error(t("m.sync.busy"));
}

// ── Hesap sahibi ───────────────────────────────────────────────────────────
//
// Su terazisinin sahibini artık motor tutuyor (`sync.owner`). Buradaki eski kayıt bir
// geçiş önlemi: motor, sahibi yazılmamış veriyi o an girilen hesaba ait SAYAR; bu telefon
// başka hesapla senkron olmuşsa iki hesabın verisi birleşmesin diye önce buna bakılır.
const OWNER_KEY = "resonance.syncOwner";

const storage = () => (globalThis as { localStorage?: Storage }).localStorage;

/** Bu cihazın verisi artık şu an girilmiş hesaba ait. */
export async function rememberSyncOwner(): Promise<void> {
  const id = await getUserId();
  if (id) storage()?.setItem(OWNER_KEY, `${syncUrl()}|${id}`);
}

/** Oturum açık ama ilk senkron yönü henüz seçilmemiş mi? */
export async function needsFirstSync(): Promise<boolean> {
  const id = await getUserId();
  if (!id) return false;
  const known = storage()?.getItem(OWNER_KEY);
  if (known && known !== `${syncUrl()}|${id}`) return true;
  if (!(await hasSyncedBefore())) return true;
  if (!known) await rememberSyncOwner();
  return false;
}

/** Oturum tazelendi: başlamamış ya da kapanmış senkronu sürdürür, çalışana dokunmaz. */
export async function resumeSync(): Promise<void> {
  if (!(await needsFirstSync())) await startSync();
}

/** Girişten sonra canlı senkronu başlatır; yön seçilmemişse bekler ve false döner. */
export async function startSyncIfReady(): Promise<boolean> {
  if (await needsFirstSync()) return false;
  // Oturum kendiliğinden düştüyse motor hâlâ "başladı" sanır ve eski kanala
  // bağlı kalırdı → önce kapat.
  stopSync();
  await startSync();
  return true;
}
