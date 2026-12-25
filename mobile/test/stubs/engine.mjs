export const eng = { loaded: null, prepared: null, started: [], fail: null };
export const loadedItemUid = () => eng.loaded;
export const startItem = async (i) => { if (eng.fail?.(i)) throw new Error("UNPLAYABLE"); eng.loaded = i.uid; eng.started.push(i.id); return true; };
export const prepareUpcoming = async (p) => { eng.prepared = p?.item ?? null; };
export const preparedNext = () => null, skipToPrepared = async () => false, markUnloaded = () => { eng.loaded = null; }, adoptActive = async (uid) => { eng.loaded = uid; await eng.onAdopt?.(); }, refreshGain = async () => {}, dropPrepared = async () => {};
