export const plays = [];
export const recordPlay = async (t, ms, context) => void plays.push({ id: t.id, ms, context });
