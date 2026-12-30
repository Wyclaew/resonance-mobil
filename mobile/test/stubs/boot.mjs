/** Açılış taklidi: `during` açılış sürerken olanı (ör. duraklat tuşu) canlandırır. */
export const boot = { during: null };
export const bootData = async () => {};
export const bootPlayer = async () => { await new Promise((r) => setImmediate(r)); boot.during?.(); };
