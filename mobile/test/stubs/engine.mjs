export const eng = { loaded: null, prepared: null, started: [], fail: null };
export const loadedItemUid = () => eng.loaded;
export const startItem = async (i, o) => { eng.startMs = o?.startMs ?? 0; if (eng.fail?.(i)) throw new Error(eng.errorText ?? "UNPLAYABLE"); eng.loaded = i.uid; eng.started.push(i.id); return true; };
export const prepareUpcoming = async (p) => { eng.prepared = p?.item ?? null; eng.prepareCalls = (eng.prepareCalls ?? 0) + 1; return eng.prepareOk?.() ?? true; };
export const preparedNext = () => null, skipToPrepared = async () => false, markUnloaded = () => { eng.loaded = null; }, silenceStale = async () => { eng.loaded = null; eng.silenced = true; }, adoptActive = async (uid) => { eng.loaded = uid; await eng.onAdopt?.(); }, refreshGain = async () => {}, dropPrepared = async () => {}, dropStreamedNext = async () => false;
