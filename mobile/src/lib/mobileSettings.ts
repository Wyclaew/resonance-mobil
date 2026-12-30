// Mobile'a ÖZEL ayarlar. Masaüstünde karşılığı olmadığı için `useSettingsStore`
// (kopya) genişletilmez; değerler aynı `settings` tablosuna yazılır.
//
// ⚠️ Anahtarlar `SYNCED_SETTING_KEYS` beyaz listesinde YOK → senkronlanmaz.
// Doğrusu bu: "yalnız Wi-Fi" telefonun kararı, masaüstünü ilgilendirmez.
import * as Network from "expo-network";
import { create } from "zustand";

import * as Extractor from "../../modules/resonance-extractor";

import { loadSettings, setSetting } from "./settings";
import { useConnection } from "../store/useConnection";

const KEY_WIFI_ONLY = "mobile.wifiOnly";
const KEY_DATA_SAVER = "mobile.dataSaver";
const KEY_AMBIENT = "mobile.ambientSeconds";
const KEY_PLAYLIST_RADIO = "mobile.playlistRadio";
const KEY_BOOST = "mobile.volumeBoostDb";

/** Ses yükseltici kademeleri (dB); 0 = kapalı. */
export const BOOST_STEPS = [0, 3, 6] as const;
export type BoostDb = (typeof BOOST_STEPS)[number];

/** Bozuk ya da bilinmeyen kayıt KAPALI sayılır: beklenmedik yüksek ses olmasın. */
export const parseBoost = (raw: string | undefined): BoostDb => BOOST_STEPS.find((db) => String(db) === raw) ?? 0;

/** 0 dB tam olarak 1 olmalı: yerel taraf 1'i "kapalı" sayar. */
export const boostGain = (db: BoostDb): number => 10 ** (db / 20);

export interface MobileSettings {
  /** İndirme yalnız Wi-Fi'dayken yapılsın mı? Varsayılan AÇIK (veri kotası). */
  wifiOnly: boolean;
  /** Mobil veride akış düşük kalitede (~50 kbps) çalsın mı? Varsayılan KAPALI. */
  dataSaver: boolean;
  /**
   * Oynatıcı açıkken kaç sn dokunulmazsa ambiyans (0 = kapalı).
   * ⚠️ Masaüstünün `appearance.screensaverSeconds` ayarı SENKRONLANIYOR —
   * telefonda onu kullanmak (ya da varsayılanını yazmak) masaüstünün
   * ekran koruyucusunu değiştirirdi. Telefonun bağlamı farklı: ayrı anahtar.
   */
  ambientSeconds: number;
  /**
   * Listeyi önerili (akıllı karışık) çalarken öneriler O LİSTEDEN tohumlansın mı?
   * Varsayılan AÇIK — kullanıcı isteği: "spor listemde metal varsa, genel zevkim
   * Türkçe olsa da o listeyi dinlerken metal önersin". Kapalıysa genel zevk.
   */
  playlistRadio: boolean;
  /** Telefonun hoparlörüne/kulaklığına göre seçilir; masaüstünün ayarından ayrı. */
  volumeBoostDb: BoostDb;
}

const DEFAULTS: MobileSettings = { wifiOnly: true, dataSaver: false, ambientSeconds: 0, playlistRadio: true, volumeBoostDb: 0 };

export const useMobileSettings = create<MobileSettings>(() => ({ ...DEFAULTS }));

/** Şu an hücresel veride miyiz? (akış kalitesi kararı eşzamanlı okunur) */
let cellular = false;
export const onCellular = () => cellular;

export async function loadMobileSettings(): Promise<MobileSettings> {
  const raw = await loadSettings();
  const next = {
    wifiOnly: raw[KEY_WIFI_ONLY] !== "0",
    dataSaver: raw[KEY_DATA_SAVER] === "1",
    ambientSeconds: Number(raw[KEY_AMBIENT] ?? 0) || 0,
    playlistRadio: raw[KEY_PLAYLIST_RADIO] !== "0",
    volumeBoostDb: parseBoost(raw[KEY_BOOST]),
  };
  useMobileSettings.setState(next);
  Extractor.setBoost(boostGain(next.volumeBoostDb));
  // ⚠️ BEKLENMEZ: `getNetworkStateAsync` emülatörde 45 sn sürebildi (ölçüldü) ve
  // bu fonksiyon açılış zincirinde — beklenirse zayıf ağda uygulama açılmıyordu.
  const note = (net: Network.NetworkState) => {
    cellular = net.type === Network.NetworkStateType.CELLULAR;
    useConnection.setState({ offline: net.isConnected === false });
  };
  Network.addNetworkStateListener(note);
  void Network.getNetworkStateAsync()
    .then(note)
    .catch(() => {
      // ağ durumu okunamazsa Wi-Fi varsayılır (kalite düşürülmez)
    });
  return next;
}

export function getMobileSettings(): MobileSettings {
  return useMobileSettings.getState();
}

export async function setWifiOnly(value: boolean): Promise<void> {
  useMobileSettings.setState({ wifiOnly: value });
  await setSetting(KEY_WIFI_ONLY, value ? "1" : "0");
}

export async function setAmbientSeconds(value: number): Promise<void> {
  useMobileSettings.setState({ ambientSeconds: value });
  await setSetting(KEY_AMBIENT, String(value));
}

export async function setDataSaver(value: boolean): Promise<void> {
  useMobileSettings.setState({ dataSaver: value });
  await setSetting(KEY_DATA_SAVER, value ? "1" : "0");
}

export async function setPlaylistRadio(value: boolean): Promise<void> {
  useMobileSettings.setState({ playlistRadio: value });
  await setSetting(KEY_PLAYLIST_RADIO, value ? "1" : "0");
}

export async function setVolumeBoost(value: BoostDb): Promise<void> {
  useMobileSettings.setState({ volumeBoostDb: value });
  Extractor.setBoost(boostGain(value));
  await setSetting(KEY_BOOST, String(value));
}
