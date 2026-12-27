export const useDownloadStore = { subscribe: () => () => {}, getState: () => ({ downloaded: globalThis.__downloaded ?? new Set(), enqueue: async () => {} }) };
