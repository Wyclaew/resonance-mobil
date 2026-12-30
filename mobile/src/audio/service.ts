import { Vibration } from "react-native";
import TrackPlayer, { Event, State } from "react-native-track-player";

import { bootPlayer } from "../lib/boot";
import { useDownloadStore } from "../store/useDownloadStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { setWantPlaying } from "./intent";
import { recoverPlayback } from "./recover";
import { voteFromNotification } from "./voteFeedback";

/**
 * Arka plan oynatma servisi — kilit ekranı / bildirim / kulaklık tuşları.
 * Masaüstündeki `media_controls.rs` olay döngüsünün karşılığı.
 *
 * ⚠️ BUG'DI: "sonraki/önceki" doğrudan track-player'a gidiyordu
 * (`skipToNext`). Kuyruk mantığı (tekrar, karışık, Keşfet beslemesi, dinleme
 * kaydı) store'da olduğu için bu tuşlar ya hiçbir şey yapmıyor ya da öğrenmeyi
 * atlıyordu. Artık arayüzdeki düğmelerle AYNI yoldan geçer.
 *
 * ⛔ MASAÜSTÜ DERSİ (CLAUDE.md v1.8.6-1.8.8): bu servis bir hatada ÖLMEMELİ.
 * Her handler hatayı yutar.
 */
async function safely(label: string, fn: () => Promise<unknown> | unknown) {
  try {
    await bootPlayer(); // servis arayüzsüz yeniden doğmuş olabilir; olağan durumda hemen döner
    await fn();
  } catch (e) {
    console.error(`[audio] ${label} hatası (yutuldu):`, e);
  }
}

const player = () => usePlayerStore.getState();

/** Kilit ekranından indirme isteği alındı: ekran kilitliyken bildirim (toast) görünmez. */
const CONFIRM_VIBRATION_MS = 35;

/**
 * ⛔ BUG'DI: uzaktan PLAY `toggle()` çağırıyordu; çalarken gelen ikinci PLAY (kulaklık,
 * araç, `media_session dispatch play`) müziği DURDURUYORDU. PLAY yalnız başlatır.
 */
async function playOnly(): Promise<void> {
  if (player().loading) return setWantPlaying(true);
  const { state } = await TrackPlayer.getPlaybackState();
  const active = state === State.Playing || state === State.Buffering || state === State.Loading;
  // Tamponlarken duraklatılmış olabilir → yalnız gerçekten çalma isteği sürüyorsa dokunma.
  if (active && (await TrackPlayer.getPlayWhenReady())) return;
  await player().toggle();
}

/** Aynı süreçte servis ikinci kez doğabilir; ikinci dinleyici "sonraki"yi iki kez bastırırdı. */
let listening = false;

export async function PlaybackService() {
  void recoverPlayback().catch((e) => console.error("[audio] kesilen çalma sürdürülemedi:", e));
  if (listening) return;
  listening = true;
  TrackPlayer.addEventListener(Event.RemotePlay, () => safely("play", playOnly));
  // Kulaklık düğmesi / PLAY_PAUSE tuşu ayrı olaydır; dinleyicisi yoktu, basış kayboluyordu.
  TrackPlayer.addEventListener(Event.RemotePlayPause, () => safely("play-pause", () => player().toggle()));
  TrackPlayer.addEventListener(Event.RemotePause, () =>
    safely("pause", () => {
      setWantPlaying(false);
      return TrackPlayer.pause();
    })
  );
  // "Durdur" konumu sıfırlamasın: kaldığın yerden devam edilebilsin.
  TrackPlayer.addEventListener(Event.RemoteStop, () =>
    safely("stop", () => {
      setWantPlaying(false);
      return TrackPlayer.pause();
    })
  );
  TrackPlayer.addEventListener(Event.RemoteNext, () => safely("next", () => player().next("next")));
  TrackPlayer.addEventListener(Event.RemotePrevious, () => safely("previous", () => player().previous()));
  TrackPlayer.addEventListener(Event.RemoteSeek, ({ position }) =>
    safely("seek", () => TrackPlayer.seekTo(position))
  );
  // Ses odağı kaybı (arama, başka uygulama) `autoHandleInterruptions` ile
  // track-player'da; burada ayrıca ele almak duraklatılmış müziği geri açıyordu.
  // Kilit ekranı / bildirim oyu — arayüzdeki oyla AYNI yoldan geçer
  // (`vote.ts`), yoksa oy sessizce öğrenmeye katılmazdı.
  TrackPlayer.addEventListener(Event.RemoteLike, () => safely("like", () => voteFromNotification(1)));
  TrackPlayer.addEventListener(Event.RemoteDislike, () => safely("dislike", () => voteFromNotification(-1)));
  // Kilit ekranındaki ⬇ düğmesi (yerel adı "bookmark"): çalan parçayı indir.
  TrackPlayer.addEventListener(Event.RemoteBookmark, () =>
    safely("download", async () => {
      const track = player().current;
      if (track && track.source !== "local") {
        await useDownloadStore.getState().enqueue(track);
        Vibration.vibrate(CONFIRM_VIBRATION_MS);
      }
    })
  );
}
