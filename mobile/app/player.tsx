import { Image } from "expo-image";
import { isRealPlaylist } from "../src/lib/playlistProfile";
import { router, useIsFocused } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useSleepTimer } from "../src/audio/sleepTimer";
import { BarMark } from "../src/components/BarMark";
import { DeviceSheet, useRemoteQueues } from "../src/components/DevicePicker";
import { Icon } from "../src/components/Icon";
import { KarmaControl } from "../src/components/KarmaControl";
import { Lyrics } from "../src/components/Lyrics";
import { Seekbar } from "../src/components/Seekbar";
import { SleepSheet } from "../src/components/SleepSheet";
import { TrackRow } from "../src/components/TrackRow";
import { useTrackSheet } from "../src/components/TrackSheet";
import { Artwork, EmptyState, Eyebrow, IconButton } from "../src/components/ui";
import { hapticTap } from "../src/lib/haptics";
import { useLang, useT } from "../src/lib/i18n.mobile";
import { reasonText } from "../src/lib/recommender";
import { bestThumb } from "../src/lib/thumbs";
import { useDownloadStore } from "../src/store/useDownloadStore";
import { useOverlay } from "../src/store/useOverlay";
import { usePlayback } from "../src/store/usePlayback";
import { DISCOVERY_ID, usePlayerStore } from "../src/store/usePlayerStore";
import { usePlaylistStore } from "../src/store/usePlaylistStore";
import { SMART_LISTS } from "../src/lib/smartLists";
import { useMobileSettings } from "../src/lib/mobileSettings";
import { useToastStore } from "../src/store/useToastStore";
import { alpha, useColors } from "../src/theme";
import { useLiveProgress } from "../src/audio/useLiveProgress";

/**
 * Tam ekran oynatıcı — masaüstündeki alt çubuk + sıra paneli + sözler.
 * Mini oynatıcıdan açılır, aşağı ok kapatır.
 */
export default function Player() {
  const c = useColors();
  const t = useT();
  const lang = useLang();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const current = usePlayerStore((s) => s.current);
  const queue = usePlayerStore((s) => s.queue);
  const index = usePlayerStore((s) => s.index);
  const loading = usePlayerStore((s) => s.loading);
  const error = usePlayerStore((s) => s.error);
  const shuffleMode = usePlayerStore((s) => s.shuffleMode);
  const repeat = usePlayerStore((s) => s.repeat);
  const radioPlaylistId = usePlayerStore((s) => s.radioPlaylistId);
  const playing = usePlayback((s) => s.playing);
  const buffering = usePlayback((s) => s.buffering);
  const sleep = useSleepTimer();
  const [showLyrics, setShowLyrics] = useState(false);
  const [sleepOpen, setSleepOpen] = useState(false);
  const [addedTo, setAddedTo] = useState<string | null>(null);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const { rows: remoteRows } = useRemoteQueues();
  const playlistName = usePlaylistStore((s) => s.playlists.find((p) => p.id === current?.playlistId)?.name);
  const touched = useIdleAmbient();

  if (!current) {
    return (
      <View className="bg-bg flex-1" style={{ paddingTop: insets.top }}>
        <View className="h-14 flex-row items-center px-2">
          <IconButton name="chevronDown" label={t("common.close")} onPress={() => router.back()} />
        </View>
        <EmptyState text={t("player.searchAndPlay")} action={t("m.tab.search")} onAction={() => router.replace("/search")} />
      </View>
    );
  }

  const art = Math.min(width - 48, 420);
  const inDiscovery = radioPlaylistId === DISCOVERY_ID;

  // Çalan öneriyi tek dokunuşla listeye al (Spotify `aligned_curation`).
  async function addCurrentToList(playlistId: string) {
    if (!current) return;
    const added = await usePlaylistStore.getState().addTrack(playlistId, current);
    setAddedTo(current.id);
    useToastStore.getState().show(t(added ? "m.suggest.added" : "m.addTo.alreadyHere"), added ? "success" : "info");
  }
  const smartList = SMART_LISTS.find((l) => current.playlistId === `smart:${l.id}`);
  const context = inDiscovery
    ? t("nav.discover")
    : current.playlistId?.startsWith("artist:")
      ? current.playlistId.slice(7)
      : smartList
        ? t(smartList.labelKey)
      : playlistName
        ? playlistName
        : current.isRecommendation
          ? t("rec.badge")
          : t("m.tab.search");
  const upNext = queue.slice(index + 1, index + 4);
  const busy = loading || buffering;
  const sleeping = !!sleep.endsAt || sleep.afterTrack;

  function openMenu(tab: "player" | "song") {
    if (!current) return;
    useTrackSheet.getState().open(current, {
      tab,
      player: {
        lyricsOn: showLyrics,
        toggleLyrics: () => setShowLyrics((v) => !v),
        openSleep: () => setSleepOpen(true),
        openDevices: () => setDevicesOpen(true),
      },
    });
  }

  return (
    <View className="bg-bg flex-1" onTouchStart={touched}>
      {/* Arka plan: kapağın bulanık, koyulaştırılmış hali — ekrana derinlik ve
          şarkıya özgü renk verir, yazıyı bozmaz. */}
      <Image
        source={{ uri: bestThumb(current.thumbnail, 160) }}
        style={{ position: "absolute", width: "100%", height: "75%", opacity: c.isLight ? 0.4 : 0.75 }}
        blurRadius={40}
        contentFit="cover"
        transition={400}
      />
      <View
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: alpha(c.bg, c.isLight ? 0.7 : 0.55) }}
      />

      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top, paddingBottom: insets.bottom + 28 }}
        showsVerticalScrollIndicator={false}
      >
        <View className="h-14 flex-row items-center px-2">
          <IconButton name="chevronDown" label={t("common.close")} onPress={() => router.back()} size={26} />
          <View className="flex-1 items-center px-2">
            <Eyebrow>{current.playlistId && !inDiscovery ? t("m.player.fromList") : t("m.player.playing")}</Eyebrow>
            <Text className="text-text text-[13px]" style={{ fontFamily: "Inter_600SemiBold" }} numberOfLines={1}>
              {context}
            </Text>
          </View>
          <View>
            <IconButton
              name="more"
              label={t(sleeping ? "m.player.menuSleepOn" : "m.player.menu")}
              onPress={() => openMenu("player")}
            />
            {sleeping ? (
              <View pointerEvents="none" className="bg-accent absolute right-1.5 top-1.5 h-2 w-2 rounded-full" />
            ) : null}
          </View>
        </View>

        <View className="items-center px-6 pt-4">
          {showLyrics ? (
            <View style={{ width: art, height: art }} className="bg-surface/60 rounded-2xl px-5 py-4">
              <LyricsLive />
            </View>
          ) : (
            <Pressable onPress={() => setShowLyrics(true)} onLongPress={() => router.push("/ambient")}>
              <Artwork uri={current.thumbnail} size={art} radius={16} style={{ elevation: 14 }} />
            </Pressable>
          )}
        </View>

        <View className="px-6 pt-7">
          <View className="flex-row items-start">
            <View className="flex-1 pr-2">
              {current.isRecommendation ? (
                <View className="mb-1.5 flex-row items-center">
                  <BarMark size={11} alive={playing} />
                  <Text
                    className="text-accent ml-2 flex-1 text-[10px]"
                    style={{ fontFamily: "JetBrainsMono_500Medium", letterSpacing: 0.4 }}
                    numberOfLines={1}
                  >
                    {current.isProbe ? t("discover.probe") : reasonText(current.recReason, lang)}
                  </Text>
                  {isRealPlaylist(radioPlaylistId) && addedTo !== current.id ? (
                    <Pressable
                      onPress={() => void addCurrentToList(radioPlaylistId)}
                      hitSlop={10}
                      accessibilityRole="button"
                      accessibilityLabel={t("m.suggest.addToThis")}
                      className="ml-2 flex-row items-center"
                    >
                      <Icon name="plus" size={13} color={c.accent} />
                      <Text className="text-accent text-[11px]" style={{ fontFamily: "Inter_600SemiBold" }}>
                        {t("m.suggest.addShort")}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
              <Text className="text-text text-[24px] leading-[29px]" style={{ fontFamily: "Archivo_800ExtraBold" }} numberOfLines={2}>
                {current.title}
              </Text>
              <Pressable
                onPress={() => router.push({ pathname: "/artist/[name]", params: { name: current.artist } })}
                hitSlop={6}
              >
                <Text className="text-muted mt-1 text-[15px]" numberOfLines={1}>
                  {current.artist}
                </Text>
              </Pressable>
            </View>
            <KarmaControl item={current} />
          </View>

          <View className="mt-5">
            <Seekbar />
          </View>

          {error ? (
            <Text className="text-down mt-2 text-[12px]" numberOfLines={2}>
              {error}
            </Text>
          ) : null}

          <View className="mt-3 flex-row items-center justify-between">
            <IconButton
              name={shuffleMode === "smart" ? "sparkles" : "shuffle"}
              label={shuffleMode === "off" ? t("player.shuffleOff") : shuffleMode === "shuffle" ? t("player.shuffleOn") : t("player.shuffleSmart")}
              active={shuffleMode !== "off"}
              color={shuffleMode === "off" ? c.faint : c.accent}
              onPress={() => usePlayerStore.getState().cycleShuffle()}
            />
            <IconButton name="skipBack" label={t("player.previous")} size={30} filled onPress={() => void usePlayerStore.getState().previous()} />
            <Pressable
              onPress={() => {
                hapticTap();
                void usePlayerStore.getState().toggle();
              }}
              accessibilityLabel={playing ? t("player.pause") : t("player.play")}
              className="bg-accent h-[74px] w-[74px] items-center justify-center rounded-full active:opacity-85"
              style={{ elevation: 10 }}
            >
              {busy ? (
                <BarMark size={24} alive color={c.onAccent} />
              ) : (
                <View style={{ marginLeft: playing ? 0 : 3 }}>
                  <Icon name={playing ? "pause" : "play"} size={32} filled color={c.onAccent} />
                </View>
              )}
            </Pressable>
            <IconButton name="skipForward" label={t("player.next")} size={30} filled onPress={() => void usePlayerStore.getState().next("next")} />
            <IconButton
              name={repeat === "one" ? "repeatOne" : "repeat"}
              label={repeat === "off" ? t("player.repeatOff") : repeat === "all" ? t("player.repeatAll") : t("player.repeatOne")}
              color={repeat === "off" ? c.faint : c.accent}
              onPress={() => usePlayerStore.getState().cycleRepeat()}
            />
          </View>
        </View>

        {current.source !== "local" ? (
          <View className="mt-5 items-center">
            <DownloadButton onOpenSong={() => openMenu("song")} />
          </View>
        ) : null}

        {upNext.length ? (
          <View className="mt-8 px-4">
            <Pressable onPress={() => router.push("/queue")} className="mb-1 flex-row items-center justify-between px-2">
              <Eyebrow>{t("discover.upNext")}</Eyebrow>
              <Text className="text-accent text-[12px]" style={{ fontFamily: "Inter_500Medium" }}>
                {t("m.common.seeAll")}
              </Text>
            </Pressable>
            {upNext.map((item, i) => (
              <TrackRow
                key={item.uid}
                track={item}
                note={item.recReason ? reasonText(item.recReason, lang) : undefined}
                sheet={{ queueUid: item.uid }}
                onPress={() => void usePlayerStore.getState().jumpTo(index + 1 + i)}
              />
            ))}
          </View>
        ) : null}
      </ScrollView>
      <SleepSheet open={sleepOpen} onClose={() => setSleepOpen(false)} />
      <DeviceSheet rows={remoteRows} open={devicesOpen} onClose={() => setDevicesOpen(false)} />
    </View>
  );
}

/** Tek alt düğme: boş → yüzde → ✓. İndirilmişken dokunmak kaldırma seçeneğini açar. */
function DownloadButton({ onOpenSong }: { onOpenSong: () => void }) {
  const t = useT();
  const current = usePlayerStore((s) => s.current);
  const downloaded = useDownloadStore((s) => (current ? s.downloaded.has(current.id) : false));
  const job = useDownloadStore((s) => (current ? s.jobs[current.id] : undefined));
  if (!current) return null;
  // Önden indirme kullanıcının isteği değil: yüzde gösterme.
  const active = !downloaded && !!job && !job.speculative && ["queued", "running", "waiting"].includes(job.status);
  const percent = `${Math.round((job?.progress ?? 0) * 100)}%`;
  if (active) {
    return (
      <View
        accessible
        accessibilityLabel={`${t("player.download")} ${percent}`}
        className="h-12 min-w-12 items-center justify-center"
      >
        <Text className="text-accent text-[13px]" style={{ fontFamily: "JetBrainsMono_500Medium" }}>
          {percent}
        </Text>
      </View>
    );
  }
  return (
    <IconButton
      name={downloaded ? "checkCircle" : "download"}
      label={t(downloaded ? "m.player.downloaded" : "player.download")}
      active={downloaded}
      size={24}
      onPress={() => (downloaded ? onOpenSong() : void useDownloadStore.getState().enqueue(current))}
    />
  );
}

/**
 * Masaüstü "ambiyans ekranı": X sn etkileşim olmazsa çalan şarkı tam ekran.
 * Mobilde YALNIZ oynatıcı açıkken ve çalarken (Ayarlar → Görünüm; 0 = kapalı).
 */
function useIdleAmbient(): () => void {
  const seconds = useMobileSettings((s) => s.ambientSeconds);
  const playing = usePlayback((s) => s.playing);
  const focused = useIsFocused();
  // Açık menünün üstüne gelmesin; kapanınca süre baştan sayılır.
  const sheetOpen = useOverlay((s) => s.sheets > 0);
  const [touchedAt, setTouchedAt] = useState(Date.now());
  useEffect(() => {
    if (!seconds || !playing || !focused || sheetOpen) return;
    const id = setTimeout(() => router.push("/ambient"), seconds * 1000);
    return () => clearTimeout(id);
  }, [seconds, playing, focused, sheetOpen, touchedAt]);
  return () => setTouchedAt(Date.now());
}

/** Sözler kendi ilerleme aboneliğiyle — oynatıcının tamamı saniyede 4 kez çizilmesin. */
function LyricsLive() {
  const current = usePlayerStore((s) => s.current);
  const { position } = useLiveProgress(300);
  if (!current) return null;
  return <Lyrics track={current} positionMs={position * 1000} large />;
}
