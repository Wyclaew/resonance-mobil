import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useWindowDimensions,
  View,
  Text,
  type FlatList,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

import { useT } from "../lib/i18n.mobile";
import { indexAt, isLongList, offsetToShow, scrollRatio, trackRowHeight, type ListLayout } from "../lib/listLayout";
import { usePlayerStore } from "../store/usePlayerStore";
import { useColors } from "../theme";
import { IconButton } from "./ui";

/** Kaydırma bu kadar durunca "durdu" sayılır. */
const SETTLE_MS = 200;
/** Tutamaç son hareketten sonra bu kadar görünür kalır. */
const HIDE_MS = 1200;
/** "Çalana git": bu kadar ekrandan uzaksa kaydırarak değil, doğrudan gidilir. */
const ANIMATED_JUMP_SCREENS = 3;

const THUMB_HEIGHT = 52;
/** Dokunma alanı; görünen çubuk daha ince. Dar tutulur ki satırların ⋮ düğmesi çalışsın. */
const THUMB_HIT_WIDTH = 26;
const TRACK_TOP = 8;
const BUBBLE = 52;

export interface FastScroll<T> {
  listRef: React.RefObject<FlatList<T> | null>;
  /** FlatList'e yayılır: `<FlatList {...scroll.listProps} />`. */
  listProps: {
    ref: React.RefObject<FlatList<T> | null>;
    getItemLayout: (data: unknown, index: number) => { length: number; offset: number; index: number };
    onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
    onLayout: (e: LayoutChangeEvent) => void;
    onContentSizeChange: (w: number, h: number) => void;
    scrollEventThrottle: number;
    showsVerticalScrollIndicator: boolean;
  };
  /** Liste başlığını saran görünüme verilir: satır konumları başlığın altından başlar. */
  onHeaderLayout: (e: LayoutChangeEvent) => void;
  isMoving: () => boolean;
  goTo: (index: number) => void;
  long: boolean;
  /** Tutamacın görünürlüğünü dinler. Ekranın durumu değil: her kaydırmada bütün liste çizilmesin. */
  onVisible: React.RefObject<((on: boolean) => void) | null>;
  y: SharedValue<number>;
  viewport: SharedValue<number>;
  content: SharedValue<number>;
  drag: (ratio: number) => number;
  dragEnd: () => void;
}

/**
 * Uzun parça listesinin kaydırma durumu. Satırlar `TrackRow` (notsuz) olmalı:
 * yükseklikleri bilindiği için liste herhangi bir yere ölçmeden atlayabilir.
 */
export function useFastScroll<T>({
  count,
  hasHeader = true,
  onSettle,
}: {
  count: number;
  /** Başlık o an çiziliyor mu (liste içi aramada gizleniyor)? */
  hasHeader?: boolean;
  /** Kaydırma durdu. `atEnd`: listenin sonu görünüyor. */
  onSettle?: (atEnd: boolean) => void;
}): FastScroll<T> {
  const { fontScale } = useWindowDimensions();
  const row = trackRowHeight(fontScale);
  const listRef = useRef<FlatList<T>>(null);
  const [measuredHeader, setMeasuredHeader] = useState(0);
  const [long, setLong] = useState(false);
  const onVisible = useRef<((on: boolean) => void) | null>(null);
  const header = hasHeader ? measuredHeader : 0;

  const y = useSharedValue(0);
  const viewport = useSharedValue(0);
  const content = useSharedValue(0);
  // Aynı değerlerin JS kopyası: olaylarda paylaşılan değeri okumak iş parçacığı bekletir.
  const m = useRef({ y: 0, viewport: 0, content: 0, dragging: false, moving: false });
  const layout = useRef<ListLayout>({ header, row, count });
  layout.current = { header, row, count };
  const settleRef = useRef(onSettle);
  settleRef.current = onSettle;

  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const frame = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (settleTimer.current) clearTimeout(settleTimer.current);
      if (hideTimer.current) clearTimeout(hideTimer.current);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    []
  );

  const moved = useCallback(() => {
    m.current.moving = true;
    if (settleTimer.current) clearTimeout(settleTimer.current);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    if (m.current.dragging) return;
    settleTimer.current = setTimeout(() => {
      const s = m.current;
      s.moving = false;
      settleRef.current?.(s.y + s.viewport >= s.content - s.viewport / 2);
    }, SETTLE_MS);
    hideTimer.current = setTimeout(() => onVisible.current?.(false), HIDE_MS);
  }, []);

  const resized = useCallback(() => setLong(isLongList(m.current.viewport, m.current.content)), []);

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const next = e.nativeEvent.contentOffset.y;
      m.current.y = next;
      y.value = next;
      onVisible.current?.(true);
      moved();
    },
    [moved, y]
  );
  const onLayout = useCallback(
    (e: LayoutChangeEvent) => {
      m.current.viewport = e.nativeEvent.layout.height;
      viewport.value = m.current.viewport;
      resized();
    },
    [resized, viewport]
  );
  const onContentSizeChange = useCallback(
    (_w: number, h: number) => {
      m.current.content = h;
      content.value = h;
      resized();
    },
    [resized, content]
  );
  const onHeaderLayout = useCallback((e: LayoutChangeEvent) => setMeasuredHeader(e.nativeEvent.layout.height), []);
  const getItemLayout = useCallback(
    (_data: unknown, index: number) => ({ length: row, offset: header + row * index, index }),
    [row, header]
  );

  const goTo = useCallback((index: number) => {
    const s = m.current;
    const offset = offsetToShow(layout.current, index, s.viewport, s.content);
    const near = Math.abs(offset - s.y) < s.viewport * ANIMATED_JUMP_SCREENS;
    listRef.current?.scrollToOffset({ offset, animated: near });
  }, []);

  /** Tutamaç sürükleniyor. Parmağın altındaki satırın sırasını döndürür (balon için). */
  const drag = useCallback((ratio: number) => {
    const s = m.current;
    s.dragging = true;
    const offset = ratio * Math.max(0, s.content - s.viewport);
    // Kare başına tek kaydırma: parmak olayları kareden sık gelir.
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      listRef.current?.scrollToOffset({ offset, animated: false });
    });
    return indexAt(layout.current, offset + ratio * s.viewport);
  }, []);
  const dragEnd = useCallback(() => {
    if (!m.current.dragging) return;
    m.current.dragging = false;
    moved();
  }, [moved]);
  const isMoving = useCallback(() => m.current.moving, []);

  const listProps = useMemo(
    () => ({
      ref: listRef,
      getItemLayout,
      onScroll,
      onLayout,
      onContentSizeChange,
      scrollEventThrottle: 16,
      // Uzun listede tutamaç konumu zaten gösteriyor; iki çubuk üst üste binmesin.
      showsVerticalScrollIndicator: !long,
    }),
    [getItemLayout, onScroll, onLayout, onContentSizeChange, long]
  );

  return { listRef, listProps, onHeaderLayout, isMoving, goTo, long, onVisible, y, viewport, content, drag, dragEnd };
}

/**
 * Hızlı kaydırma tutamacı. Yalnız tutamacın kendisi dokunulur (kenar boydan boya
 * dokunulur olsaydı satırların ⋮ düğmesi çalışmazdı); sürüklerken balon çıkar.
 * Listeyle aynı kapsayıcıya konur: `<View className="flex-1"><FlatList/><FastScroller/></View>`.
 */
export function FastScroller<T>({
  scroll,
  labelAt,
  bottom,
}: {
  scroll: FastScroll<T>;
  /** Balon metni: baş harf ya da sıra numarası. */
  labelAt: (index: number) => string;
  /** Alttaki mini oynatıcı ve uzak cihaz çubuğunun payı (`useBottomSpace`). */
  bottom: number;
}) {
  const c = useColors();
  const { y, viewport, content, drag, dragEnd, long, onVisible } = scroll;
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    onVisible.current = setVisible;
    return () => {
      onVisible.current = null;
    };
  }, [onVisible]);
  const [label, setLabel] = useState<string | null>(null);
  const labelRef = useRef(labelAt);
  labelRef.current = labelAt;

  const dragging = useSharedValue(false);
  const dragTop = useSharedValue(0);
  const startTop = useSharedValue(0);

  const gesture = useMemo(() => {
    const onDrag = (ratio: number) => {
      const index = drag(ratio);
      setLabel(index < 0 ? null : labelRef.current(index));
    };
    const onEnd = () => {
      setLabel(null);
      dragEnd();
    };
    return Gesture.Pan()
      .minDistance(0)
      .onStart(() => {
        const range = Math.max(0, viewport.value - TRACK_TOP - bottom - THUMB_HEIGHT);
        startTop.value = scrollRatio(y.value, viewport.value, content.value) * range;
        dragTop.value = startTop.value;
        dragging.value = true;
      })
      .onUpdate((e) => {
        const range = Math.max(0, viewport.value - TRACK_TOP - bottom - THUMB_HEIGHT);
        dragTop.value = Math.min(range, Math.max(0, startTop.value + e.translationY));
        runOnJS(onDrag)(range > 0 ? dragTop.value / range : 0);
      })
      .onFinalize(() => {
        dragging.value = false;
        runOnJS(onEnd)();
      });
  }, [bottom, drag, dragEnd, dragging, dragTop, startTop, y, viewport, content]);

  const position = useAnimatedStyle(() => {
    const range = Math.max(0, viewport.value - TRACK_TOP - bottom - THUMB_HEIGHT);
    const top = dragging.value ? dragTop.value : scrollRatio(y.value, viewport.value, content.value) * range;
    return { transform: [{ translateY: top }] };
  });
  const shown = visible || label !== null;
  // Süs değil, durum göstergesi: "animasyonları azalt" açıkken de solar.
  const fade = useAnimatedStyle(() => ({
    opacity: withTiming(shown ? 1 : 0, { duration: shown ? 90 : 260, reduceMotion: ReduceMotion.Never }),
  }));

  if (!long) return null;
  return (
    <Animated.View
      pointerEvents={shown ? "box-none" : "none"}
      importantForAccessibility="no-hide-descendants"
      style={[{ position: "absolute", right: 0, top: TRACK_TOP, height: THUMB_HEIGHT }, position, fade]}
    >
      {label !== null ? (
        <View
          pointerEvents="none"
          className="bg-accent absolute items-center justify-center rounded-full"
          style={{ right: THUMB_HIT_WIDTH + 14, height: BUBBLE, minWidth: BUBBLE, paddingHorizontal: 12 }}
        >
          <Text style={{ color: c.onAccent, fontFamily: "Archivo_700Bold", fontSize: 20 }} numberOfLines={1} allowFontScaling={false}>
            {label}
          </Text>
        </View>
      ) : null}
      <GestureDetector gesture={gesture}>
        <View style={{ width: THUMB_HIT_WIDTH, height: THUMB_HEIGHT, alignItems: "flex-end", justifyContent: "center" }}>
          <View
            style={{
              width: label !== null ? 7 : 5,
              height: THUMB_HEIGHT - 8,
              marginRight: 3,
              borderRadius: 4,
              backgroundColor: label !== null ? c.accent : c.muted,
            }}
          />
        </View>
      </GestureDetector>
    </Animated.View>
  );
}

/** Üst çubukta "çalana git": yalnız uzun listede ve çalan parça bu listedeyse görünür. */
export function GoToPlaying<T extends { id: string }>({ scroll, items }: { scroll: FastScroll<T>; items: T[] }) {
  const t = useT();
  const currentId = usePlayerStore((s) => s.current?.id);
  const index = useMemo(() => (currentId ? items.findIndex((x) => x.id === currentId) : -1), [items, currentId]);
  if (!scroll.long || index < 0) return null;
  return <IconButton name="bars" label={t("player.goToPlaying")} onPress={() => scroll.goTo(index)} />;
}

/** Balon metni: metnin baş harfi, yoksa sıra numarası. */
export function initialOf(text: string | undefined, index: number, lang: string): string {
  const first = [...(text ?? "").trim()][0];
  return first ? first.toLocaleUpperCase(lang) : String(index + 1);
}
