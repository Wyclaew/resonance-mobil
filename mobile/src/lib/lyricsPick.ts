/**
 * lrclib yanıtından söz seçimi — masaüstünün Rust `clean_title` + `pick_lyrics` işlevlerinin
 * aynısı (`src-tauri/src/commands.rs`). Saf: Node'da test edilir.
 */
export interface LrclibItem {
  duration?: number;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
}

/** `get_lyrics` komutunun ham yanıtı (alan adları Rust'taki gibi). */
export interface RawLyrics {
  synced: string | null;
  plain: string | null;
  lyrics_ms: number;
}

const FEAT_MARKERS = [" feat.", " feat ", " ft.", " ft ", " featuring "];

/** Parantez içi ve "feat" kuyruğu atılır; "Sanatçı - Şarkı" → "Şarkı". */
export function cleanTitle(title: string, artist: string): string {
  let t = title.replace(/\([^)]*\)/g, "").replace(/\[[^\]]*\]/g, "");
  const lower = t.toLowerCase();
  for (const marker of FEAT_MARKERS) {
    const at = lower.indexOf(marker);
    if (at >= 0) {
      t = t.slice(0, at);
      break;
    }
  }
  const dash = t.indexOf(" - ");
  if (dash >= 0 && artist) t = t.slice(dash + 3);
  return t.trim();
}

const text = (v: string | null | undefined): string | null => (v?.trim() ? v : null);

/** Zamanlı sözlerden süresi çalan parçaya EN YAKIN olan (remix/uzun sürüm sözü kaymasın). */
export function pickLyrics(items: LrclibItem[], durationMs: number): RawLyrics {
  const seconds = durationMs / 1000;
  const distance = (it: LrclibItem) =>
    typeof it.duration === "number" && seconds > 0 ? Math.abs(it.duration - seconds) : 1e6;
  let best: LrclibItem | null = null;
  for (const it of items) {
    if (text(it.syncedLyrics) && (!best || distance(it) < distance(best))) best = it;
  }
  const plain = items.map((it) => text(it.plainLyrics)).find((p) => p !== null) ?? null;
  if (!best) return { synced: null, plain, lyrics_ms: 0 };
  return {
    synced: text(best.syncedLyrics),
    plain: text(best.plainLyrics) ?? plain,
    lyrics_ms: Math.trunc((best.duration ?? 0) * 1000),
  };
}
