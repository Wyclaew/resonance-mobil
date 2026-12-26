import * as Network from "expo-network";

import { prewarmUrls } from "../audio/urlCache";
import { autoBackup } from "./dbBackup";
import { getDb } from "./db";
import { ensureDiscoverWeek } from "./discoverWeek";
import { pruneCache, sweepOrphanFiles } from "./downloads";
import { auditRelinks } from "./relink";
import { migrateRecBlocks } from "./recBlocksMigrate";
import { checkForUpdate } from "./updater";
import { onTracksRepaired, repairPlaceholderTracks } from "./repairTracks";
import { t } from "./i18n.mobile";
import { onAuthEvent, wasSignOutIntentional } from "./sync/client";
import { onPlaceholders, onRemoteApplied, stopSync } from "./sync/engine";
import { resumeSync } from "./syncControl";
import { useCovers } from "../store/useCovers";
import { restoreDownloadQueue, useDownloadStore } from "../store/useDownloadStore";
import { DISCOVERY_ID, prewarmDiscovery, usePlayerStore } from "../store/usePlayerStore";
import { usePlaylistStore } from "../store/usePlaylistStore";
import { useSettingsStore } from "../store/useSettingsStore";
import { useToastStore } from "../store/useToastStore";
import { useUpdate } from "../store/useUpdate";
import type { PlaylistTrack, Track } from "../types";
import * as pl from "./playlists";
import { offlineListIds } from "./playlistPrefs";
import { installStyleMigration, loadPlaylistStyles } from "./playlistStyleSync";

/**
 * Açılıştan SONRA arka planda koşan işler (masaüstü App.tsx açılış bloğunun
 * karşılığı). Hiçbiri arayüzü bekletmez; hiçbirinin hatası uygulamayı durdurmaz.
 */
let startupDone = false;

export function runStartupTasks(): void {
  // ⚠️ YALNIZ BİR KEZ: derin bağlantı / bildirime dokunma kök görünümü yeniden
  // kurabiliyor (ölçüldü: `resonance://player` → "Running main" iki kez) ve kök
  // düzenin açılış etkisi tekrar koşuyordu → dinleyiciler, güncelleme denetimi,
  // yedek ve onarım turları ikişer kez.
  if (startupDone) return;
  startupDone = true;
  // Kütüphane durumu: listeler + indirilenler (satırlardaki ✓).
  void usePlaylistStore.getState().refresh();
  void useDownloadStore
    .getState()
    .refresh()
    .then(restoreDownloadQueue)
    .catch((e) => console.warn("[açılış] indirme sırası geri yüklenemedi:", e));
  const loadStyles = () =>
    void loadPlaylistStyles().catch((e) => console.warn("[liste tarzı] yüklenemedi:", e));
  loadStyles();
  installStyleMigration();
  void getDb()
    .then((db) => db.select<{ id: string }[]>("SELECT id FROM playlists WHERE deleted = 0"))
    .then((rows) => migrateRecBlocks(rows.map((r) => r.id)))
    .catch((e) => console.warn("[önerme] eski işaretler taşınamadı:", e));
  // Başka cihazdan liste geldiyse kütüphane tazelensin; senkron yeni yer tutucu
  // açmış olabilir → kısa bir gecikmeyle onarım turu (Wi-Fi'da, turda sınırlı).
  let repairTimer: ReturnType<typeof setTimeout> | null = null;
  // Yalnız değişen tablo okunur: diğer cihaz çalarken konumu 15 saniyede bir gelir.
  onRemoteApplied((tables) => {
    if (tables.has("settings")) void useSettingsStore.getState().load();
    if (!["tracks", "playlists", "playlist_tracks"].some((name) => tables.has(name))) return;
    void usePlaylistStore.getState().refresh();
    loadStyles(); // başka cihazda değişen liste tarzı
    if (repairTimer) clearTimeout(repairTimer);
    repairTimer = setTimeout(() => void repairPlaceholderTracks(), 8000);
  });
  // ⚠️ Oturum sessizce düşebiliyor: kullanıcı senkronun çalıştığını sanmasın diye haber verilir.
  // Süresi dolmuş oturumla internetsiz açılınca oturum ancak ağ dönünce tazelenir; o ana
  // kadar başlamamış senkron buradan başlar. Olayın içinden supabase çağrısı kilitlenir.
  onAuthEvent((event) => {
    if (event === "SIGNED_OUT") {
      stopSync();
      if (!wasSignOutIntentional()) useToastStore.getState().show(t("sync.sessionLost"), "error");
    } else if (event === "TOKEN_REFRESHED") {
      setTimeout(() => void resumeSync().catch((e) => console.warn("[sync] sürdürülemedi:", e)), 0);
    }
  });
  // Pull eksik üyelik için yer tutucu açtı → adlarını hemen doldurmaya çalış
  // (eskiden onarım yalnız açılışta ve Wi-Fi'a geçince koşuyordu).
  onPlaceholders(() => {
    if (repairTimer) clearTimeout(repairTimer);
    repairTimer = setTimeout(() => void repairPlaceholderTracks(), 3000);
  });
  onTracksRepaired(() => {
    void usePlaylistStore.getState().refresh();
    void useCovers.getState().refresh();
  });
  // Wi-Fi'a geçince bekleyen onarım sürsün (yeni kurulumda ilk senkron mobil veride olabilir).
  Network.addNetworkStateListener((s) => {
    if (s.type === Network.NetworkStateType.WIFI) void repairPlaceholderTracks();
  });

  // Kaldığın yerden devam: kuyruk duraklatılmış gelir, adresi şimdiden ısıtılır.
  usePlayerStore.getState().restore();
  const st = usePlayerStore.getState();
  if (st.current && st.current.source !== "local") void prewarmUrls([st.current.sourceId]);

  // ⚠️ Budama AYARLAR YÜKLENDİKTEN SONRA (masaüstü dersi): önce çağrılırsa
  // varsayılan sınır uygulanır, kullanıcının küçük sınırı hiç işlemez.
  const limit = useSettingsStore.getState().cacheLimitGb * 1024 ** 3;
  void pruneCache(limit).catch(() => {});
  setTimeout(() => {
    void sweepOrphanFiles()
      .then((n) => n && console.log(`[açılış] kaydı olmayan ${n} ses dosyası silindi`))
      .catch((e) => console.warn("[açılış] ses klasörü taranamadı:", e));
  }, 30_000);

  // Açılışın yoğun okuma anından sonra (senkron ilk turu, ana sayfa sorguları).
  setTimeout(() => void autoBackup(), 20_000);

  // ⭐ Yeni sürüm denetimi (kullanıcı isteği): açılışta bir kez, ağ varsa.
  // İstek küçük (GitHub Releases JSON); indirmeyi KULLANICI onaylar.
  setTimeout(() => {
    void (async () => {
      try {
        const net = await Network.getNetworkStateAsync();
        if (!net.isConnected) return;
        const info = await checkForUpdate();
        if (info) useUpdate.getState().prompt(info);
      } catch (e) {
        console.warn("[güncelleme] denetlenemedi:", e);
      }
    })();
  }, 9000);

  // Ağ işleri yalnız Wi-Fi'da ve biraz gecikmeli: açılış anı zaten yoğun.
  setTimeout(() => void wifiTasks(), 6000);
}

async function wifiTasks(): Promise<void> {
  try {
    const net = await Network.getNetworkStateAsync();
    if (net.type !== Network.NetworkStateType.WIFI) return;
    // Keşfet'e basınca anında başlasın (kayıt yazılmaz, kullanılınca yazılır).
    // Geri gelen kuyruk Keşfet değilse de ısıt: eskiden yalnız boş açılışta ısınıyordu.
    const { radioActive, radioPlaylistId } = usePlayerStore.getState();
    if (!radioActive || radioPlaylistId !== DISCOVERY_ID) void prewarmDiscovery();
    // Haftalık Keşif: masaüstü de üretir, ama telefon tek cihazsa hafta listesi
    // hiç oluşmazdı. Ayar SENKRONLU → aynı hafta listesi her cihazda aynı kalır.
    void ensureDiscoverWeek().catch((e) => console.warn("[haftalık keşif] üretilemedi:", e));
    // Eski eşleştirmenin yanlış şarkıya bağladığı parçaları onar (her bağlantı bir kez).
    const relinked = await auditRelinks().catch(() => 0);
    if (relinked) void usePlaylistStore.getState().refresh();
    await autoDownloadTop();
    await fillOfflineLists();
  } catch (e) {
    console.warn("[açılış] arka plan işleri:", e);
  }
}

/** "Çevrimdışı tut" işaretli listelerin eksik şarkıları (sonradan eklenenler) Wi-Fi'da insin. */
async function fillOfflineLists(): Promise<void> {
  const ids = offlineListIds();
  if (!ids.length) return;
  const downloaded = useDownloadStore.getState().downloaded;
  let queued = 0;
  for (const id of ids) {
    const tracks = await pl.getPlaylistTracks(id).catch(() => [] as PlaylistTrack[]);
    const missing = tracks.filter((t) => t.source !== "local" && !downloaded.has(t.id));
    if (missing.length) queued += await useDownloadStore.getState().enqueueMany(missing);
  }
  if (queued) console.log(`[açılış] çevrimdışı listeler: ${queued} parça kuyruğa alındı`);
}

/** En çok dinlenen N parçayı çevrimdışına al (Ayarlar → Otomatik indirme). */
async function autoDownloadTop(): Promise<void> {
  const n = useSettingsStore.getState().autoDownloadTop;
  if (!n || n <= 0) return;
  const db = await getDb();
  const rows = await db.select<(Track & { durationMs: number })[]>(
    `SELECT t.id, t.source, t.source_id AS sourceId, t.title, t.artist, t.album,
            t.duration_ms AS durationMs, t.thumbnail
       FROM play_history h JOIN tracks t ON t.id = h.track_id
      WHERE t.source = 'youtube'
        AND t.id NOT IN (SELECT track_id FROM cache WHERE downloaded = 1)
      GROUP BY t.id
      ORDER BY SUM(h.ms_played) DESC
      LIMIT $1`,
    [n]
  );
  if (!rows.length) return;
  console.log(`[açılış] otomatik indirme: ${rows.length} parça`);
  await useDownloadStore.getState().enqueueMany(rows.map((r) => ({ ...r, thumbnail: r.thumbnail ?? undefined })));
}
