export const plays = [];
export const recordPlay = async (t, ms, context, playlistId = null, rec = { isRec: false }, heardAt) =>
  void plays.push({ id: t.id, ms, context, playlistId, ...rec, heardAt });
