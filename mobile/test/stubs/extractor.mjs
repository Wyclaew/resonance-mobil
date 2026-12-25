export const calls = [];
export let impl = { resolve: async (id) => ({ sourceId: id, streams: [] }), resolveMany: async () => [] };
export const resolve = (id) => (calls.push(id), impl.resolve(id));
export const resolveMany = (ids) => impl.resolveMany(ids);
const no = async () => [];
export const radio = no, search = no, searchVideos = no, playlist = no, scanLocal = no, loudness = no, isIgnoringBatteryOptimizations = () => true;
export const SLEEP_FINISHED_EVENT = "resonance-sleep-finished";
export const pickStream = (streams) => streams[0];
export const setSleepTimer = () => true, setVoteState = () => true, setCurrentGain = () => true, startHeadlessTask = () => true, holdCpu = () => {};
