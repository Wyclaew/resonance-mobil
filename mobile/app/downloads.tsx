import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { FlatList, Text, View } from "react-native";

import { FastScroller, GoToPlaying, useFastScroll } from "../src/components/FastScroller";
import { useBottomSpace } from "../src/components/MiniPlayer";
import { TrackRow } from "../src/components/TrackRow";
import { Button, EmptyState, Eyebrow, IconButton, Segmented, TopBar } from "../src/components/ui";
import { cachedTracks, type CachedTrack } from "../src/lib/downloads";
import { bytes as fmtBytes } from "../src/lib/fmt";
import { useLang, useT } from "../src/lib/i18n.mobile";
import { useDownloadStore } from "../src/store/useDownloadStore";
import { usePlayerStore } from "../src/store/usePlayerStore";
import { useSettingsStore } from "../src/store/useSettingsStore";
import { useVersionPicker } from "../src/store/useVersionPicker";

/**
 * İndirilenler — masaüstü `DownloadsView`: internet olmadan çalabileceğin
 * şarkılar. Mobilde ayrıca geçici önbellek (çalarken inenler) ayrı sekmede
 * görünür; LRU sınırı ve kalan yer tek satırda.
 */
export default function Downloads() {
  const t = useT();
  const lang = useLang();
  const bottom = useBottomSpace(false);
  const limitGb = useSettingsStore((s) => s.cacheLimitGb);
  const downloaded = useDownloadStore((s) => s.downloaded);
  const active = useDownloadStore(
    (s) => Object.values(s.jobs).filter((j) => !j.speculative && (j.status === "running" || j.status === "queued")).length
  );
  const [rows, setRows] = useState<CachedTrack[]>([]);
  const [tab, setTab] = useState<"kept" | "temp">("kept");

  const load = useCallback(() => {
    void cachedTracks()
      .then(setRows)
      .catch((e) => console.warn("[indirilenler] okunamadı:", e));
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );
  // Ekran açıkken bir indirme bitti ya da kaldırıldı → liste tazelensin.
  useEffect(() => load(), [downloaded, load]);

  const kept = useMemo(() => rows.filter((r) => r.downloaded), [rows]);
  const temp = useMemo(() => rows.filter((r) => !r.downloaded), [rows]);
  const shown = tab === "kept" ? kept : temp;
  const scroll = useFastScroll<CachedTrack>({ count: shown.length });
  const total = rows.reduce((a, r) => a + (r.bytes || 0), 0);

  return (
    <View className="bg-bg flex-1">
      <TopBar title={t("downloads.title")} right={<GoToPlaying scroll={scroll} items={shown} />} />
      <View className="flex-1">
      <FlatList
        {...scroll.listProps}
        data={shown}
        keyExtractor={(r) => r.id}
        contentContainerStyle={{ paddingBottom: bottom, paddingHorizontal: 4 }}
        ListHeaderComponent={
          <View className="px-4 pb-3" onLayout={scroll.onHeaderLayout}>
            <Text className="text-faint text-[11px]" style={{ fontFamily: "JetBrainsMono_400Regular" }}>
              {`${fmtBytes(total, lang)} / ${limitGb > 0 ? `${limitGb} GB` : t("settings.cacheLimitOff")}${
                active ? ` · ${t("m.downloads.active", { n: active })}` : ""
              }`}
            </Text>
            <DownloadQueue />
            <View className="mt-4">
              <Segmented
                value={tab}
                onChange={setTab}
                options={[
                  { value: "kept", label: `${t("settings.downloadsKept")} · ${kept.length}` },
                  { value: "temp", label: `${t("settings.tempCache")} · ${temp.length}` },
                ]}
              />
            </View>
            <View className="mt-3">
              <Eyebrow>{tab === "kept" ? t("downloads.count", { count: kept.length }) : t("settings.tempCacheDesc")}</Eyebrow>
            </View>
            {shown.length ? (
              <View className="mt-3 flex-row items-center gap-2">
                <Button
                  small
                  kind="secondary"
                  icon="play"
                  label={t("playlist.playOrdered")}
                  onPress={() => void usePlayerStore.getState().playNow(shown[0], shown)}
                />
                <IconButton name="shuffle" label={t("playlist.playShuffled")} onPress={() => void usePlayerStore.getState().playShuffled(shown)} />
              </View>
            ) : null}
          </View>
        }
        renderItem={({ item }) => (
          <TrackRow track={item} meta={fmtBytes(item.bytes, lang)} onPress={() => void usePlayerStore.getState().playNow(item, shown)} />
        )}
        ListEmptyComponent={<EmptyState icon="download" text={tab === "kept" ? t("downloads.emptyState") : t("m.downloads.tempEmpty")} />}
      />
      <FastScroller scroll={scroll} bottom={bottom} labelAt={(i) => String(i + 1)} />
      </View>
    </View>
  );
}

/** İndirme kuyruğu kendi aboneliğiyle: ilerleme saniyede ~4 kez gelir, liste onunla çizilmesin. */
function DownloadQueue() {
  const t = useT();
  const jobs = useDownloadStore((s) => s.jobs);
  // Sürenler, bağlantı bekleyenler ve nedeniyle başarısızlar.
  const queueJobs = Object.values(jobs).filter((j) => j.status !== "done" && !j.speculative);
  if (!queueJobs.length) return null;
  return (
    <View className="bg-surface border-border mt-4 rounded-2xl border px-3 py-2">
      <View className="flex-row items-center justify-between px-1 pb-1 pt-1">
        <Eyebrow>{t("m.downloads.queue", { n: queueJobs.length })}</Eyebrow>
        {queueJobs.some((j) => j.status === "failed") ? (
          <Text onPress={() => useDownloadStore.getState().clearFailed()} className="text-muted text-[12px]">
            {t("common.clear")}
          </Text>
        ) : null}
      </View>
      {queueJobs.slice(0, 12).map((j) => (
        <View key={j.track.id} className="flex-row items-center py-1.5">
          <View className="flex-1 pl-1">
            <Text className="text-text text-[13px]" numberOfLines={1}>
              {j.track.title || j.track.sourceId}
            </Text>
            <Text
              className={j.status === "failed" ? "text-down text-[11px]" : "text-muted text-[11px]"}
              numberOfLines={2}
            >
              {j.status === "running"
                ? `${Math.round(j.progress * 100)}%`
                : j.status === "queued"
                  ? t("m.downloads.queued")
                  : (j.error ?? "")}
            </Text>
          </View>
          {j.status === "failed" && j.needsPick ? (
            // Otomatik arama çalınabilir sürüm bulamadı: yeniden denemek boşuna, seçtir.
            <Button
              small
              kind="ghost"
              icon="wand"
              label={t("m.version.pick")}
              onPress={() => useVersionPicker.getState().open(j.track, { download: true })}
            />
          ) : j.status === "failed" || j.status === "waiting" ? (
            <Button small kind="ghost" icon="refresh" label={t("error.retry")} onPress={() => useDownloadStore.getState().retry(j.track.id)} />
          ) : null}
        </View>
      ))}
    </View>
  );
}
