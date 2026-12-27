export const State = { Playing: "playing", Paused: "paused", Error: "error", Ended: "ended", None: "none", Buffering: "buffering", Loading: "loading", Ready: "ready" };
const en = new Proxy({}, { get: (_, k) => String(k) });
export const Event = en, Capability = en, RepeatMode = en, RatingType = en, AppKilledPlaybackBehavior = en, PitchAlgorithm = en, TrackType = en, usePlaybackState = () => ({}), useProgress = () => ({}), useActiveTrack = () => null;

/** Kuyruğu gerçekten tutan taklit: motor testleri sıra ve yarışlara bakıyor. */
export const tp = { position: 0, duration: 200, log: [], queue: [], active: 0 };
const tick = () => new Promise((r) => setImmediate(r));

export default {
  setupPlayer: tick,
  updateOptions: tick,
  setRepeatMode: tick,
  getProgress: async () => ({ position: tp.position, duration: tp.duration }),
  getPlaybackState: async () => ({ state: "playing" }),
  play: async () => void tp.log.push("play"),
  pause: async () => void tp.log.push("pause"),
  seekTo: async (s) => void tp.log.push("seek" + s),
  reset: async () => { await tick(); tp.queue = []; tp.active = 0; },
  load: async (t) => { await tick(); tp.queue = [t]; tp.active = 0; },
  add: async (t) => { await tick(); tp.queue.push(t); },
  remove: async (idx) => { await tick(); for (const i of [...idx].sort((a, b) => b - a)) { tp.queue.splice(i, 1); if (i < tp.active) tp.active--; } },
  removeUpcomingTracks: async () => { await tick(); tp.queue.splice(tp.active + 1); },
  skip: async (i) => { await tick(); tp.active = i; },
  getQueue: async () => { await tick(); return [...tp.queue]; },
  getActiveTrackIndex: async () => { await tick(); return tp.active; },
  addEventListener: () => ({ remove() {} }),
  setVolume: async () => {},
};
