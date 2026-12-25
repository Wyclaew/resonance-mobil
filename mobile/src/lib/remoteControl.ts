import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import { AppState } from "react-native";
import { create } from "zustand";

import { getDeviceId } from "./device";
import {
  clockOffset,
  estimatedPosition,
  isVoteCounted,
  nextVotePhase,
  pickDevice,
  rowTime,
  VOTE_COUNT_MS,
  type CloudVote,
  type VotePhase,
} from "./remoteLogic";
import { getSupabase, getUserId } from "./sync/client";
import { syncAnonKey, syncUrl } from "./sync/config";

/**
 * ⭐ BAŞKA CİHAZI KUMANDA ET — kullanıcı isteği (2026-11): "bilgisayarda çalarken
 * telefonda görünsün, bilgisayardaki oynatıcıyı telefondan kontrol edeyim (Spotify
 * Connect gibi)". Ses o cihazda çalmaya devam eder; burada yalnız DURUM ve KOMUT.
 *
 * - Durum: masaüstünün yayınladığı `now_playing` satırı, senkronu beklemeden
 *   doğrudan Supabase'ten + Realtime (yerel kopya 8 sn+ geride kalabiliyor).
 * - Komut: `remote_commands` satırı; masaüstü `src/lib/remote.ts` dinler, uygular
 *   ve siler (v1.9.6+). Eylemler: play/pause/toggle/next/prev/seek(ms)/vote(±1).
 *
 * ⚠️ Masaüstü `now_playing`'i en sık 15 sn'de bir yazar → konum tahminidir
 * (`updated_at`'ten beri geçen süre eklenir), duraklat/devam ise anında yansır.
 */
export interface RemotePlayback {
  deviceId: string;
  deviceName: string;
  trackId: string;
  title: string;
  artist: string;
  thumbnail?: string;
  durationMs: number;
  positionMs: number;
  playing: boolean;
  /** Satırın yazıldığı an, SUNUCU saatiyle (`remoteLogic.rowTime`). */
  updatedAt: number;
}

/** Bilgisayardaki şarkıya telefondan verilen son oy. */
export interface RemoteVote {
  trackId: string;
  dir: 1 | -1;
  phase: VotePhase;
}

export type RemoteAction = "play" | "pause" | "toggle" | "next" | "prev" | "seek" | "vote";

const POLL_MS = 20_000;
/**
 * Komuttan sonra masaüstünün yeni satırı senkron gecikmesiyle (8 sn+) gelir; bu
 * sürede gelen ESKİ satır iyimser durumu geri çevirmesin (düğme titremesin).
 */
const OPTIMISTIC_HOLD_MS = 30_000;

interface NowPlayingRow {
  device_id: string;
  device_name: string | null;
  track_id: string | null;
  title: string | null;
  artist: string | null;
  thumbnail: string | null;
  duration_ms: number | null;
  position_ms: number | null;
  playing: number | null;
  updated_at: number | null;
  synced_at: string | null;
  deleted: number | null;
}

interface RemoteState {
  device: RemotePlayback | null;
  vote: RemoteVote | null;
}

export const useRemotePlayback = create<RemoteState>(() => ({ device: null, vote: null }));

/**
 * Sunucu − telefon saat farkı. Masaüstü 60 sn'den eski komutu atıyor ve satır yaşı
 * da sunucu saatiyle ölçülüyor → telefonun saati şaşarsa çubuk kaybolmasın,
 * komut boşa gitmesin.
 */
const CLOCK_REFRESH_MS = 60 * 60 * 1000;
const CLOCK_WAIT_MS = 3000;
let serverOffset = 0;
let offsetReadAt = 0;

export const serverNow = (): number => Date.now() + serverOffset;

async function readServerClock(): Promise<void> {
  if (offsetReadAt && Math.abs(Date.now() - offsetReadAt) < CLOCK_REFRESH_MS) return;
  const sentAt = Date.now();
  try {
    const res = await fetch(`${syncUrl()}/auth/v1/health`, { headers: { apikey: syncAnonKey() } });
    const receivedAt = Date.now();
    const offset = clockOffset(res.headers.get("date"), sentAt, receivedAt);
    if (offset === null) return;
    serverOffset = offset;
    offsetReadAt = receivedAt;
  } catch {
    /* ağ yok → bir sonraki tazelemede; o zamana kadar telefon saati */
  }
}

function toPlayback(r: NowPlayingRow): RemotePlayback {
  return {
    deviceId: r.device_id,
    deviceName: r.device_name || "Device",
    trackId: r.track_id ?? "",
    title: r.title ?? "",
    artist: r.artist ?? "",
    thumbnail: r.thumbnail ?? undefined,
    durationMs: Number(r.duration_ms ?? 0),
    positionMs: Number(r.position_ms ?? 0),
    playing: r.playing === 1,
    updatedAt: rowTime(Number(r.updated_at ?? 0), r.synced_at),
  };
}

export async function refreshRemotePlayback(): Promise<void> {
  const sb = getSupabase();
  const userId = await getUserId();
  // Oturum jetonu yenilenirken kısa süre null dönebiliyor → çubuk silinmez. Gerçek
  // çıkışta `SIGNED_OUT` olayı temizler (aşağıda).
  if (!sb || !userId) return;
  // Saat okuması takılırsa çubuğu bekletme; geç gelen sonuç sonraki tura yarar.
  await Promise.race([readServerClock(), new Promise((res) => setTimeout(res, CLOCK_WAIT_MS))]);
  const { data, error } = await sb
    .from("now_playing")
    .select("device_id, device_name, track_id, title, artist, thumbnail, duration_ms, position_ms, playing, updated_at, synced_at, deleted")
    .eq("user_id", userId)
    .eq("deleted", 0)
    .neq("device_id", getDeviceId())
    .order("synced_at", { ascending: false })
    .limit(10);
  if (error) {
    console.warn("[kumanda] now_playing okunamadı:", error.message);
    return;
  }
  const pick = pickDevice(((data ?? []) as NowPlayingRow[]).map(toPlayback), serverNow());
  const prev = useRemotePlayback.getState().device;
  const keepOptimistic =
    !!prev && !!pick && prev.deviceId === pick.deviceId && prev.updatedAt > pick.updatedAt && serverNow() - prev.updatedAt < OPTIMISTIC_HOLD_MS;
  useRemotePlayback.setState({ device: keepOptimistic ? prev : pick });
}

let watchedClient: SupabaseClient | null = null;
let authSub: { unsubscribe: () => void } | null = null;
let channel: RealtimeChannel | null = null;
let channelUser: string | null = null;
let poll: ReturnType<typeof setInterval> | null = null;

/**
 * Uygulama açıkken: Realtime + seyrek yoklama (Realtime düşerse de güncel kalsın).
 * Oturum olayları dinlenir: sonradan girişte izleme kendiliğinden başlar, çıkışta
 * durur. Tekrar çağırmak güvenlidir.
 */
export function startRemoteWatch(): void {
  attachClient();
  // Yalnız uygulama öndeyken yokla: ekran kapalı saatlerce çalmada boşa istek olmasın
  // (Realtime zaten güncel tutuyor; öne gelince RemoteDeviceBar bir kez tazeler).
  poll ??= setInterval(() => {
    if (AppState.currentState !== "active") return;
    // "Kendi projen"e geçilince istemci değişir → yeni istemcinin oturumunu dinle.
    attachClient();
    void refreshRemotePlayback();
  }, POLL_MS);
}

function attachClient(): void {
  const sb = getSupabase();
  if (sb === watchedClient) return;
  authSub?.unsubscribe();
  stopChannel();
  watchedClient = sb;
  offsetReadAt = 0;
  authSub = null;
  if (!sb) return;
  const { data } = sb.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT") stopChannel();
    else if (session) openChannel(sb, session.user.id);
  });
  authSub = data.subscription;
}

function stopChannel(): void {
  if (channel) void watchedClient?.removeChannel(channel);
  channel = null;
  channelUser = null;
  useRemotePlayback.setState({ device: null, vote: null });
}

function openChannel(sb: SupabaseClient, userId: string): void {
  if (channelUser === userId) return;
  stopChannel();
  channelUser = userId;
  channel = sb
    .channel("resonance-now-playing")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "now_playing", filter: `user_id=eq.${userId}` },
      () => void refreshRemotePlayback()
    )
    .subscribe();
  // Oturum olayının içinden istemciye istek atmak kilitleniyor (supabase-js) → sonraki tura bırak.
  setTimeout(() => void refreshRemotePlayback(), 0);
}

/**
 * Komut satırını yazar; başarılıysa kimliği ve gönderim anı döner.
 * ⚠️ Oyda `payload` DÜZ parça kimliğidir (JSON değil): masaüstü `remote.ts` onu çalan
 * parçanın kimliğiyle doğrudan karşılaştırır, tutmazsa oyu yok sayar.
 */
async function insertCommand(
  device: RemotePlayback,
  action: RemoteAction,
  value?: number,
  payload?: string
): Promise<{ id: string; sentAt: number } | null> {
  const sb = getSupabase();
  const userId = await getUserId();
  if (!sb || !userId) return null;
  const id = globalThis.crypto.randomUUID();
  const sentAt = Math.round(serverNow());
  const { error } = await sb.from("remote_commands").insert({
    user_id: userId,
    id,
    target_device: device.deviceId,
    action,
    value: value ?? null,
    payload: payload ?? null,
    created_at: sentAt,
  });
  if (error) {
    console.warn("[kumanda] komut gönderilemedi:", error.message);
    return null;
  }
  return { id, sentAt };
}

/** Komutu hedef cihaza gönderir; durum iyimser güncellenir (gerçeği Realtime getirir). */
export async function sendRemote(action: Exclude<RemoteAction, "vote">, value?: number): Promise<boolean> {
  const device = useRemotePlayback.getState().device;
  if (!device || !(await insertCommand(device, action, value))) return false;
  const now = serverNow();
  if (action === "toggle" || action === "play" || action === "pause") {
    const playing = action === "toggle" ? !device.playing : action === "play";
    useRemotePlayback.setState({
      device: { ...device, playing, positionMs: estimatedPosition(device, now), updatedAt: now },
    });
  } else if (action === "seek" && typeof value === "number") {
    useRemotePlayback.setState({ device: { ...device, positionMs: value, updatedAt: now } });
  }
  return true;
}

const VOTE_REPLY_POLL_MS = 1500;
const VOTE_COUNT_POLL_MS = 3000;
/** Sonuç yazısı bu kadar kalır, sonra satır yine sanatçıyı gösterir. */
const VOTE_RESULT_MS = 6000;
let voteRun = 0;

/**
 * Bilgisayarda çalan şarkıya oy. Masaüstü sonucu bildirmiyor; iki dolaylı işaret var:
 * komutu alınca satırını siler (iletildi), oyu yazınca `votes` satırı buluta çıkar
 * (sayıldı). Bekleme süresi gibi bir nedenle reddederse durum "iletildi"de kalır.
 */
export async function voteRemote(dir: 1 | -1): Promise<VotePhase | null> {
  const { device, vote } = useRemotePlayback.getState();
  if (!device || vote?.phase === "pending") return null;
  const run = ++voteRun;
  const trackId = device.trackId;
  const show = (phase: VotePhase) => {
    if (run === voteRun) useRemotePlayback.setState({ vote: { trackId, dir, phase } });
  };
  let phase: VotePhase = "pending";
  show(phase);
  try {
    const sent = await insertCommand(device, "vote", dir, trackId);
    phase = sent ? await followVote(sent, { trackId, deviceId: device.deviceId, dir }, () => run === voteRun, show) : "failed";
  } catch (e) {
    console.warn("[kumanda] oy izlenemedi:", e);
    phase = "failed";
  }
  show(phase);
  setTimeout(() => {
    if (run === voteRun) useRemotePlayback.setState({ vote: null });
  }, VOTE_RESULT_MS);
  return phase;
}

async function followVote(
  sent: { id: string; sentAt: number },
  want: { trackId: string; deviceId: string; dir: 1 | -1 },
  current: () => boolean,
  show: (phase: VotePhase) => void
): Promise<VotePhase> {
  const sb = getSupabase();
  const userId = await getUserId();
  let phase: VotePhase = "pending";
  if (!sb || !userId) return phase;
  const startedAt = Date.now();
  while (current() && Date.now() - startedAt < VOTE_COUNT_MS) {
    await new Promise((r) => setTimeout(r, phase === "delivered" ? VOTE_COUNT_POLL_MS : VOTE_REPLY_POLL_MS));
    let commandGone = phase === "delivered";
    let counted = false;
    if (commandGone) {
      const { data } = await sb
        .from("votes")
        .select("track_id, device_id, value, created_at")
        .eq("user_id", userId)
        .eq("track_id", want.trackId)
        .eq("deleted", 0)
        .order("created_at", { ascending: false })
        .limit(5);
      counted = isVoteCounted((data ?? []) as CloudVote[], { ...want, sentAt: sent.sentAt });
    } else {
      const { data, error } = await sb.from("remote_commands").select("id").eq("user_id", userId).eq("id", sent.id);
      commandGone = !error && data.length === 0;
    }
    const next = nextVotePhase(phase, { commandGone, counted }, Date.now() - startedAt);
    if (next === "noReply") {
      // Komutu geri çek: bilgisayar sonra açılırsa eski oy başka şarkıya gitmesin.
      // Silinecek satır yoksa bilgisayar tam bu sırada almıştır.
      const { data, error } = await sb.from("remote_commands").delete().eq("user_id", userId).eq("id", sent.id).select("id");
      if (error || data.length > 0) return "noReply";
      phase = "delivered";
    } else phase = next;
    if (phase === "counted") return phase;
    show(phase);
  }
  return phase;
}
