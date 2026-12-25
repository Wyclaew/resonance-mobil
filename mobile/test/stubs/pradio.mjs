export const isRealPlaylist = (id) => !!id && !id.startsWith("__") && !id.includes(":"), recommendFor = async () => globalThis.__recs ?? [];
