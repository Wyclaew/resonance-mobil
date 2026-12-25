import { useSegments } from "expo-router";
import { useEffect, useState } from "react";
import { AppState, Pressable, Text, View } from "react-native";
import Animated, { FadeInDown, FadeOutDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { hapticSuccess, hapticTap, hapticWarn } from "../lib/haptics";
import { useT, type Key } from "../lib/i18n.mobile";
import { mmss } from "../lib/fmt";
import {
  refreshRemotePlayback,
  sendRemote,
  serverNow,
  startRemoteWatch,
  useRemotePlayback,
  voteRemote,
  type RemotePlayback,
} from "../lib/remoteControl";
import { estimatedPosition, type VotePhase } from "../lib/remoteLogic";
import { useOverlay } from "../store/useOverlay";
import { usePlayerStore } from "../store/usePlayerStore";
import { useToastStore } from "../store/useToastStore";
import { useColors } from "../theme";
import { BarMark } from "./BarMark";
import { Icon } from "./Icon";
import { MINI_PLAYER_HEIGHT, REMOTE_BAR_SPACE, TAB_BAR_HEIGHT } from "./MiniPlayer";
import { Sheet } from "./Sheet";
import { Artwork, IconButton } from "./ui";

const REMOTE_BAR_HEIGHT = REMOTE_BAR_SPACE - 6;
const HIDDEN_ON = new Set(["player", "ambient", "onboarding", "queue"]);
const SEEK_STEP_MS = 15_000;

const VOTE_TEXT: Record<VotePhase, Key> = {
  pending: "m.remote.votePending",
  delivered: "m.remote.voteDelivered",
  counted: "m.remote.voteCounted",
  noReply: "m.remote.voteNoReply",
  failed: "m.remote.failed",
};

/**
 * "Mac'te çalıyor" çubuğu — Spotify Connect'teki "… üzerinde dinleniyor" bandı.
 * Başka cihazda çalan (ya da yakın zamanda duraklatılan) varsa mini oynatıcının
 * hemen üstünde kapak, başlık, oy ve oynat; dokununca o cihazı kumanda eden sayfa açılır.
 */
export function RemoteDeviceBar() {
  const c = useColors();
  const t = useT();
  const insets = useSafeAreaInsets();
  const segments = useSegments() as string[];
  const device = useRemotePlayback((s) => s.device);
  const hasLocal = usePlayerStore((s) => !!s.current);
  const sheetOpen = useOverlay((s) => s.sheets > 0);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    startRemoteWatch();
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active") return;
      startRemoteWatch();
      void refreshRemotePlayback();
    });
    return () => sub.remove();
  }, []);

  // Cihaz kaybolursa açık sayfa kapanmış sayılsın (yeniden görününce kendiliğinden açılmasın).
  useEffect(() => {
    if (!device) setOpen(false);
  }, [device]);

  if (!device) return null;
  const hidden = (sheetOpen && !open) || HIDDEN_ON.has(segments[0] ?? "");
  const inTabs = segments[0] === "(tabs)";
  const bottom = (inTabs ? TAB_BAR_HEIGHT + insets.bottom : insets.bottom) + 6 + (hasLocal ? MINI_PLAYER_HEIGHT : 0);

  return (
    <>
      {hidden ? null : (
        <Animated.View
          entering={FadeInDown.duration(220)}
          exiting={FadeOutDown.duration(160)}
          style={{ position: "absolute", left: 8, right: 8, bottom, height: REMOTE_BAR_HEIGHT }}
        >
          <Pressable
            onPress={() => setOpen(true)}
            className="bg-surface-2 border-border h-full flex-row items-center overflow-hidden rounded-2xl border pl-2 pr-1"
            style={{ elevation: 6 }}
            android_ripple={{ color: c.surface3 }}
            accessibilityLabel={t("m.remote.open", { device: device.deviceName })}
          >
            <Artwork uri={device.thumbnail} size={40} radius={8} />
            <View className="ml-3 flex-1">
              <Text className="text-text text-[14px]" style={{ fontFamily: "Inter_600SemiBold" }} numberOfLines={1}>
                {device.title}
              </Text>
              <View className="flex-row items-center">
                <View className="mr-1.5">
                  <BarMark size={9} alive={device.playing} />
                </View>
                <StatusText device={device} />
              </View>
            </View>
            <VoteButtons size={20} />
            <IconButton
              name={device.playing ? "pause" : "play"}
              label={device.playing ? t("player.pause") : t("player.play")}
              size={22}
              filled
              onPress={() => void command("toggle", undefined, t)}
            />
            <BarProgress device={device} />
          </Pressable>
        </Animated.View>
      )}
      <RemoteSheet open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** Alt satır: oy verildiyse durumu, yoksa cihaz ve sanatçı. */
function StatusText({ device }: { device: RemotePlayback }) {
  const c = useColors();
  const t = useT();
  const vote = useRemotePlayback((s) => s.vote);
  if (!vote) {
    return (
      <Text className="text-muted flex-1 text-[12px]" numberOfLines={1}>
        {[device.deviceName, device.artist].filter(Boolean).join(" · ")}
      </Text>
    );
  }
  const color = vote.phase === "counted" ? c.up : vote.phase === "noReply" || vote.phase === "failed" ? c.down : c.muted;
  return (
    <Text className="flex-1 text-[12px]" style={{ color }} numberOfLines={1} accessibilityLiveRegion="polite">
      {t(VOTE_TEXT[vote.phase])}
    </Text>
  );
}

function VoteButtons({ size }: { size: number }) {
  const c = useColors();
  const t = useT();
  const vote = useRemotePlayback((s) => s.vote);
  // Komut yolda ya da ulaştıysa basılan yön dolu kalır; ulaşmadıysa boşalır.
  const sent = vote && vote.phase !== "noReply" && vote.phase !== "failed" ? vote.dir : 0;
  const press = async (dir: 1 | -1) => {
    hapticTap();
    const phase = await voteRemote(dir);
    if (phase === "counted") hapticSuccess();
    else if (phase === "noReply" || phase === "failed") hapticWarn();
  };
  const busy = vote?.phase === "pending";
  return (
    <>
      <IconButton
        name="down"
        label={t("mini.dislike")}
        size={size}
        disabled={busy}
        filled={sent === -1}
        color={sent === -1 ? c.down : c.muted}
        onPress={() => void press(-1)}
      />
      <IconButton
        name="up"
        label={t("mini.like")}
        size={size}
        disabled={busy}
        filled={sent === 1}
        color={sent === 1 ? c.up : c.muted}
        onPress={() => void press(1)}
      />
    </>
  );
}

/** Bilgisayardaki konum tahmini; yalnız çalarken saniyede bir çizilir. */
function useRemotePosition(device: RemotePlayback, active: boolean): number {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    setNow(serverNow());
    if (!active || !device.playing) return;
    const id = setInterval(() => setNow(serverNow()), 1000);
    return () => clearInterval(id);
  }, [active, device]);
  return estimatedPosition(device, now);
}

/** Alt kenardaki ince ilerleme çizgisi (MiniPlayer'daki gibi). */
function BarProgress({ device }: { device: RemotePlayback }) {
  const c = useColors();
  const pos = useRemotePosition(device, true);
  if (!device.durationMs) return null;
  return (
    <View style={{ position: "absolute", left: 10, right: 10, bottom: 0, height: 2, backgroundColor: c.surface3 }}>
      <View style={{ width: `${Math.min(100, (pos / device.durationMs) * 100)}%`, height: 2, backgroundColor: c.accent }} />
    </View>
  );
}

async function command(action: Parameters<typeof sendRemote>[0], value: number | undefined, t: ReturnType<typeof useT>): Promise<void> {
  hapticTap();
  if (!(await sendRemote(action, value))) useToastStore.getState().show(t("m.remote.failed"), "error");
}

function RemoteSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const device = useRemotePlayback((s) => s.device);
  return device ? <RemoteSheetBody device={device} open={open} onClose={onClose} /> : null;
}

function RemoteSheetBody({ device, open, onClose }: { device: RemotePlayback; open: boolean; onClose: () => void }) {
  const c = useColors();
  const t = useT();
  const pos = useRemotePosition(device, open);

  useEffect(() => {
    if (open) void refreshRemotePlayback();
  }, [open]);

  const ratio = device.durationMs ? pos / device.durationMs : 0;

  return (
    <Sheet visible={open} onClose={onClose} title={t(device.playing ? "m.remote.playingOn" : "m.remote.pausedOn", { device: device.deviceName })}>
      <View className="flex-row items-center px-5 pb-4">
        <Artwork uri={device.thumbnail} size={64} radius={10} />
        <View className="ml-4 flex-1">
          <Text className="text-text text-[16px]" style={{ fontFamily: "Inter_600SemiBold" }} numberOfLines={2}>
            {device.title}
          </Text>
          <View className="mt-0.5 flex-row">
            <StatusText device={device} />
          </View>
        </View>
      </View>
      <View className="px-5">
        <View className="bg-surface-3 h-1 overflow-hidden rounded-full">
          <View style={{ width: `${Math.min(100, ratio * 100)}%`, height: 4, backgroundColor: c.accent }} />
        </View>
        <View className="mt-1.5 flex-row justify-between">
          <Text className="text-faint text-[11px]" style={{ fontFamily: "JetBrainsMono_400Regular" }}>
            {mmss(pos / 1000)}
          </Text>
          <Text className="text-faint text-[11px]" style={{ fontFamily: "JetBrainsMono_400Regular" }}>
            {mmss(device.durationMs / 1000)}
          </Text>
        </View>
      </View>
      <View className="flex-row items-center justify-evenly px-3 pb-2 pt-3">
        <IconButton name="skipBack" label={t("player.previous")} size={26} filled onPress={() => void command("prev", undefined, t)} />
        <Pressable
          onPress={() => void command("toggle", undefined, t)}
          accessibilityLabel={device.playing ? t("player.pause") : t("player.play")}
          className="bg-accent h-16 w-16 items-center justify-center rounded-full active:opacity-85"
        >
          <View style={{ marginLeft: device.playing ? 0 : 3 }}>
            <Icon name={device.playing ? "pause" : "play"} size={28} filled color={c.onAccent} />
          </View>
        </Pressable>
        <IconButton name="skipForward" label={t("player.next")} size={26} filled onPress={() => void command("next", undefined, t)} />
      </View>
      <View className="flex-row justify-center gap-6 pb-2">
        <VoteButtons size={24} />
      </View>
      <View className="flex-row justify-center gap-6 pb-4">
        <Pressable onPress={() => void command("seek", Math.max(0, pos - SEEK_STEP_MS), t)} hitSlop={8}>
          <Text className="text-muted text-[13px]">{t("m.remote.back15")}</Text>
        </Pressable>
        <Pressable onPress={() => void command("seek", pos + SEEK_STEP_MS, t)} hitSlop={8}>
          <Text className="text-muted text-[13px]">{t("m.remote.fwd15")}</Text>
        </Pressable>
      </View>
      <Text className="text-faint px-5 pb-3 text-center text-[11px]">{t("m.remote.hint", { device: device.deviceName })}</Text>
    </Sheet>
  );
}
