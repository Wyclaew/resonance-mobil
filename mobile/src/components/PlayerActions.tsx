import { router } from "expo-router";
import { View } from "react-native";

import { useSleepTimer } from "../audio/sleepTimer";
import { useT } from "../lib/i18n.mobile";
import { isRealPlaylist } from "../lib/playlistProfile";
import { usePlayerStore, DISCOVERY_ID } from "../store/usePlayerStore";
import { usePlaylistStore } from "../store/usePlaylistStore";
import type { QueueItem } from "../types";
import { ArtistActions } from "./ArtistActions";
import { useRemoteQueues } from "./DevicePicker";
import { usePlaylistStyleSheet } from "./PlaylistStyleSheet";
import { SheetAction } from "./Sheet";
import { Eyebrow } from "./ui";

/** Oynatıcının ⋮ menüsüne verdiği, kendi durumuna bağlı eylemler. */
export interface PlayerMenu {
  lyricsOn: boolean;
  toggleLyrics: () => void;
  openSleep: () => void;
  openDevices: () => void;
}

/**
 * ⋮ menüsünün "Oynatıcı" sekmesi. Kullanıcı kararı (2026-12-24): oynatıcının altında
 * yalnız indirme kalsın, gerisi burada dursun.
 */
export function PlayerActions({
  item,
  menu,
  run,
}: {
  item: QueueItem;
  menu: PlayerMenu;
  /** Menüyü kapatıp eylemi çalıştırır. */
  run: (fn: () => void | Promise<void>) => () => void;
}) {
  const t = useT();
  const upcoming = usePlayerStore((s) => Math.max(0, s.queue.length - s.index - 1));
  const radioActive = usePlayerStore((s) => s.radioActive);
  const radioPlaylistId = usePlayerStore((s) => s.radioPlaylistId);
  const locked = usePlayerStore((s) => s.lockedSeedArtist);
  const discovering = usePlayerStore((s) => s.discovering);
  const listName = usePlaylistStore((s) => s.playlists.find((p) => p.id === radioPlaylistId)?.name);
  const { endsAt, afterTrack } = useSleepTimer();
  const { rows } = useRemoteQueues();

  const sleepLabel = endsAt
    ? `${t("m.player.sleep")} · ${t("sleep.remaining", { n: Math.max(1, Math.ceil((endsAt - Date.now()) / 60_000)) })}`
    : afterTrack
      ? `${t("m.player.sleep")} · ${t("m.sleep.afterTrackShort")}`
      : t("m.player.sleep");

  return (
    <>
      <SheetAction icon="lyrics" label={t("player.lyrics")} active={menu.lyricsOn} onPress={run(menu.toggleLyrics)} />
      <SheetAction icon="listMusic" label={`${t("player.queue")} · ${upcoming}`} onPress={run(() => router.push("/queue"))} />
      <SheetAction icon="timer" label={sleepLabel} active={!!endsAt || afterTrack} onPress={run(menu.openSleep)} />
      {radioActive && isRealPlaylist(radioPlaylistId) ? (
        <SheetAction
          icon="sliders"
          label={t("m.plStyle.title")}
          onPress={run(() => usePlaylistStyleSheet.getState().open(radioPlaylistId!, listName ?? ""))}
        />
      ) : null}
      <SheetAction icon="maximize" label={t("m.player.ambient")} onPress={run(() => router.push("/ambient"))} />
      {rows.length ? <SheetAction icon="devices" label={t("device.pick")} onPress={run(menu.openDevices)} /> : null}
      {radioPlaylistId === DISCOVERY_ID ? (
        <>
          <SheetAction
            icon="radio"
            label={t("discover.moreLike")}
            onPress={run(() => usePlayerStore.getState().moreLikeThis(item))}
          />
          <SheetAction
            icon="refresh"
            label={discovering ? t("discover.preparing") : t("queue.reroll")}
            disabled={discovering}
            onPress={run(() => usePlayerStore.getState().rerollDiscovery())}
          />
          {locked ? (
            <SheetAction
              icon="lockOpen"
              label={`${t("m.discover.lockedOn", { artist: locked })} · ${t("discover.unlock")}`}
              onPress={run(() => usePlayerStore.getState().setLockedSeedArtist(null))}
            />
          ) : null}
        </>
      ) : null}
      <View className="pb-2 pt-4">
        <View className="mb-2.5 px-5">
          <Eyebrow>{t("m.player.artistPrefs", { artist: item.artist })}</Eyebrow>
        </View>
        <ArtistActions artist={item.artist} />
      </View>
    </>
  );
}
