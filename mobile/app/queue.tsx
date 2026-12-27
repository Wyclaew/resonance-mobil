import { router } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Alert, FlatList, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAddToPlaylist } from "../src/components/AddToPlaylistSheet";
import { TrackRow } from "../src/components/TrackRow";
import { Button, EmptyState, Eyebrow, IconButton } from "../src/components/ui";
import { readyIds } from "../src/lib/downloads";
import { useLang, useT } from "../src/lib/i18n.mobile";
import { reasonText } from "../src/lib/recommender";
import { useConnection } from "../src/store/useConnection";
import { DISCOVERY_ID, usePlayerStore } from "../src/store/usePlayerStore";
import type { QueueItem } from "../src/types";

/** Geçmiş ve sıradakiler tek sanal listede; `now` = aradaki düğmeler ve çalan parça. */
type QueueRow =
  | { kind: "past" | "next"; item: QueueItem; at: number }
  | { kind: "now" };

/**
 * Sıra — masaüstü `QueuePanel`: çalan, sıradakiler (atla, çıkar, yer
 * değiştir), öneri rozetleri; Keşfet'te "başka tarz" ve listeye kaydet.
 */
export default function QueueScreen() {
  const t = useT();
  const lang = useLang();
  const insets = useSafeAreaInsets();
  const queue = usePlayerStore((s) => s.queue);
  const index = usePlayerStore((s) => s.index);
  const current = usePlayerStore((s) => s.current);
  const discovery = usePlayerStore((s) => s.radioActive && s.radioPlaylistId === DISCOVERY_ID);
  const smart = usePlayerStore((s) => s.shuffleMode === "smart");
  const discovering = usePlayerStore((s) => s.discovering);
  const seeds = usePlayerStore((s) => s.discoverySeedArtists);
  const [editing, setEditing] = useState(false);
  const [showPast, setShowPast] = useState(false);

  const upcoming = useMemo(() => queue.slice(index + 1), [queue, index]);
  // İnternet yokken hangi şarkıların çalabileceği görünsün.
  const offline = useConnection((s) => s.offline);
  const [ready, setReady] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (!offline) return setReady(null);
    let live = true;
    readyIds()
      .then((ids) => live && setReady(ids))
      .catch((e) => console.warn("[sıra] hazır şarkılar okunamadı:", e));
    return () => void (live = false);
  }, [offline, queue]);
  const playable = (item: QueueItem) => !ready || item.source === "local" || ready.has(item.id);
  const past = useMemo(() => queue.slice(0, Math.max(0, index)), [queue, index]);
  // ⚠️ Geçmiş eskiden liste BAŞLIĞINDA topluca çiziliyordu: uzun Keşfet'te "çalınanları
  // göster" yüzlerce satırı bir kerede kuruyordu. Artık sanallaştırılmış satırlar.
  const rows = useMemo<QueueRow[]>(
    () => [
      ...(showPast ? past.map((item, i): QueueRow => ({ kind: "past", item, at: i })) : []),
      { kind: "now" },
      ...upcoming.map((item, i): QueueRow => ({ kind: "next", item, at: index + 1 + i })),
    ],
    [past, upcoming, showPast, index]
  );

  function confirmClear() {
    Alert.alert(t("m.queue.clear"), t("m.queue.clearBody", { n: upcoming.length }), [
      { text: t("common.cancel"), style: "cancel" },
      { text: t("m.queue.clear"), style: "destructive", onPress: () => usePlayerStore.getState().clearUpcoming() },
    ]);
  }

  const now = (
    <View>
      {upcoming.length > 1 ? (
        <View className="flex-row gap-2 px-4 pb-2">
          <Button small kind="secondary" icon="shuffle" label={t("m.queue.reshuffle")} onPress={() => usePlayerStore.getState().reshuffleUpcoming()} />
          <Button small kind="secondary" icon="x" label={t("m.queue.clear")} onPress={confirmClear} />
        </View>
      ) : null}

      {current ? (
        <View className="pt-2">
          <View className="px-4">
            <Eyebrow accent>{t("queue.nowPlaying")}</Eyebrow>
          </View>
          <TrackRow track={current} onPress={() => router.push("/player")} />
        </View>
      ) : null}
      <View className="px-4 pt-4">
        <Eyebrow>{upcoming.length ? t("queue.upcomingCount", { count: upcoming.length }) : t("queue.upcoming")}</Eyebrow>
        {ready ? (
          <Text className="text-muted mt-1 text-[12px]">{t("m.queue.offline", { n: upcoming.filter(playable).length })}</Text>
        ) : null}
      </View>
    </View>
  );

  /** `at` = parçanın kuyruktaki gerçek sırası. */
  const upcomingRow = (item: QueueItem, at: number) => (
    <TrackRow
      track={item}
      dim={!playable(item)}
      note={item.isProbe ? `◆ ${t("discover.probe")}` : item.recReason ? `${t("queue.pickBadge")} · ${reasonText(item.recReason, lang)}` : undefined}
      sheet={editing ? false : { queueUid: item.uid }}
      onPress={() => void usePlayerStore.getState().jumpTo(at)}
      right={
        editing ? (
          <View className="flex-row">
            <IconButton name="chevronUp" label="↑" size={18} disabled={at === index + 1} onPress={() => usePlayerStore.getState().moveInQueue(at, at - 1)} />
            <IconButton
              name="chevronDown"
              label="↓"
              size={18}
              disabled={at === queue.length - 1}
              onPress={() => usePlayerStore.getState().moveInQueue(at, at + 1)}
            />
            <IconButton name="x" label={t("queue.remove")} size={18} onPress={() => usePlayerStore.getState().removeFromQueue(item.uid)} />
          </View>
        ) : undefined
      }
    />
  );

  return (
    <View className="bg-bg flex-1" style={{ paddingTop: insets.top }}>
      <View className="h-14 flex-row items-center px-2">
        <IconButton name="chevronDown" label={t("common.close")} size={26} onPress={() => router.back()} />
        <Text className="text-text ml-1 flex-1 text-[17px]" style={{ fontFamily: "Archivo_700Bold" }}>
          {t("queue.title")}
        </Text>
        {upcoming.length > 1 ? (
          <IconButton name={editing ? "check" : "grip"} label={t("m.playlist.reorder")} active={editing} onPress={() => setEditing((v) => !v)} />
        ) : null}
        {queue.length ? (
          <IconButton name="listPlus" label={t("discover.saveQueue")} onPress={() => useAddToPlaylist.getState().open(queue)} />
        ) : null}
      </View>

      <FlatList
        data={rows}
        keyExtractor={(r) => (r.kind === "now" ? "now" : r.item.uid)}
        contentContainerStyle={{ paddingBottom: insets.bottom + 24, paddingHorizontal: 4 }}
        ListHeaderComponent={
          <View>
            {discovery ? (
              <View className="flex-row items-center px-4 pb-3">
                <Text className="text-muted flex-1 text-[12px]" numberOfLines={2}>
                  {seeds.length ? t("queue.styleOf", { artists: seeds.slice(0, 3).join(", ") }) : t("queue.rerollHint")}
                </Text>
                <Button small kind="secondary" icon="refresh" label={t("queue.reroll")} busy={discovering} onPress={() => void usePlayerStore.getState().rerollDiscovery()} />
              </View>
            ) : smart ? (
              <Text className="text-muted px-4 pb-3 text-[12px]">{t("player.shuffleSmart")}</Text>
            ) : null}

            {past.length ? (
              <View className="px-4 pb-1">
                <Text onPress={() => setShowPast((v) => !v)} className="text-muted py-2 text-[12px] underline">
                  {showPast ? t("m.queue.hidePast") : t("m.queue.showPast", { n: past.length })}
                </Text>
              </View>
            ) : null}
          </View>
        }
        renderItem={({ item: row }) =>
          row.kind === "now" ? (
            now
          ) : row.kind === "past" ? (
            <TrackRow track={row.item} dim onPress={() => void usePlayerStore.getState().jumpTo(row.at)} />
          ) : (
            upcomingRow(row.item, row.at)
          )
        }
        ListFooterComponent={upcoming.length ? null : <EmptyState text={queue.length ? t("queue.noMore") : t("queue.empty")} />}
      />
    </View>
  );
}
