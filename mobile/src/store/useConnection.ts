import { create } from "zustand";

/** Telefonun ağı yok mu? Besleyen: `lib/mobileSettings.ts` (açılışta ve her ağ değişiminde). */
export const useConnection = create<{ offline: boolean }>(() => ({ offline: false }));
