// MOBİL KÖPRÜ — masaüstünde `@tauri-apps/api/core`'un `invoke`'u Rust komutlarını
// çağırıyordu. Mobilde aynı komut adları NewPipeExtractor native modülüne gider.
//
// NEDEN BÖYLE: `recommender.ts` masaüstünden BİREBİR kopyalanıyor (sapma
// olmasın diye). Bu dosya, tsconfig+metro takma adıyla `@tauri-apps/api/core`
// olarak çözülür → kopya dosya tek satır değişmeden çalışır.
// Bkz. scripts/sync-core.py ve CLAUDE.md "Kod paylaşımı".
import * as Extractor from "../../modules/resonance-extractor";
import type { Track } from "../types";
import { Directory, File, Paths } from "expo-file-system";
import { cleanTitle, pickLyrics, type LrclibItem, type RawLyrics } from "./lyricsPick";

type Args = Record<string, unknown>;

async function musicRadio(args: Args): Promise<Track[]> {
  return Extractor.radio(String(args.videoId), Number(args.limit ?? 50));
}

async function searchYoutube(args: Args): Promise<Track[]> {
  // `cookiesBrowser` mobilde yok (tarayıcı çerezi kavramı yok) — yok sayılır.
  return Extractor.search(String(args.query), Number(args.limit ?? 20), true);
}

/**
 * Tür havuzu: masaüstünde YT Music küratörlü listeler `music_genre_pool` ile
 * çekiliyor. Mobilde aynı sorgu YT Music ŞARKI aramasıyla karşılanır —
 * NewPipe'ın "music_songs" sekmesi süre + sanatçıyı DOLU verir (yt-dlp'nin
 * flat-playlist çıktısı vermiyordu, CLAUDE.md).
 */
let poolTurn = 0;
async function musicGenrePool(args: Args): Promise<Track[]> {
  const query = String(args.query);
  const limit = Math.min(100, Math.max(10, Number(args.limit ?? 60)));
  // Masaüstü v1.9.7 ile aynı: aramanın getirdiği en fazla 8 KÜRATÖRLÜ listeden
  // ilki (en alakalı) + her çağrıda DÖNEN bir tane. ⛔ Eskiden mobilde yalnız
  // şarkı aramasıydı → aynı filtre hep aynı ~60 şarkıyı veriyordu; 45 günlük
  // tekrar engeli bunları tüketince Keşfet filtrenin DIŞINA taşıyordu.
  try {
    const lists = await Extractor.searchPlaylists(query, 8);
    if (lists.length) {
      const picked = [lists[0]];
      if (lists.length > 1) picked.push(lists[1 + (poolTurn++ % (lists.length - 1))]);
      const out: Track[] = [];
      for (const l of picked) {
        try {
          out.push(...(await Extractor.playlist(l.url, limit)).tracks);
        } catch (e) {
          console.warn("[tür havuzu] liste çekilemedi:", l.name, e);
        }
      }
      if (out.length) return out;
    }
  } catch (e) {
    console.warn("[tür havuzu] liste araması başarısız, şarkı aramasına düşülüyor:", e);
  }
  return Extractor.search(query, limit, true);
}

/**
 * Şarkı sözü — masaüstünde Rust `get_lyrics` komutu lrclib.net'e gidiyordu; mobilde aynı iş
 * saf `fetch` ile yapılır (native gerekmiyor). Önbellek ortak `lyrics.ts`'te (`lyrics_cache`).
 *
 * ⚠️ Ağ hatası ve 5xx FIRLATILIR: boş dönülürse `lyrics.ts` "söz yok" diye 30 gün saklar.
 */
const LYRICS_TIMEOUT_MS = 8000;
const LYRICS_RETRY_MS = 1200;

async function getLyrics(args: Args): Promise<RawLyrics> {
  const artist = String(args.artist ?? "");
  const title = String(args.title ?? "");
  const query = new URLSearchParams({ track_name: cleanTitle(title, artist), artist_name: artist });
  const url = `https://lrclib.net/api/search?${query.toString()}`;
  try {
    // lrclib ara ara 5xx veriyor (ölçüldü: 520) — bir kez kısa beklemeyle yeniden dene.
    const items = await searchLrclib(url).catch(async () => {
      await new Promise((r) => setTimeout(r, LYRICS_RETRY_MS));
      return searchLrclib(url);
    });
    return pickLyrics(items, Number(args.durationMs ?? 0));
  } catch (e) {
    const old = readOldLyricsFile(artist, title);
    if (old) return old;
    throw e;
  }
}

async function searchLrclib(url: string): Promise<LrclibItem[]> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), LYRICS_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { "user-agent": "Resonance (personal music player)" },
      signal: abort.signal,
    });
    if (!res.ok) throw new Error(`lrclib HTTP ${res.status}`);
    const items = (await res.json()) as unknown;
    return Array.isArray(items) ? (items as LrclibItem[]) : [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * v1.0.6'ya kadar sözler dosyada saklanıyordu (`lyrics/<hash>.json`). Yalnız OKUNUR: çevrimdışı
 * açılan eski sözler kaybolmasın; bulunan `lyrics_cache` tablosuna geçer.
 */
function readOldLyricsFile(artist: string, title: string): RawLyrics | null {
  try {
    const key = `${artist.toLowerCase()}|${oldCleanTitle(title).toLowerCase()}`;
    let h = 5381;
    for (let i = 0; i < key.length; i++) h = ((h << 5) + h + key.charCodeAt(i)) >>> 0;
    const f = new File(new Directory(Paths.document, "lyrics"), `${h.toString(36)}.json`);
    if (!f.exists) return null;
    const saved = JSON.parse(f.textSync()) as { key?: string; synced: string | null; plain: string | null };
    return saved.key === key ? { synced: saved.synced, plain: saved.plain, lyrics_ms: 0 } : null;
  } catch {
    return null;
  }
}

/** Eski dosya adlarının üretildiği başlık temizliği ("Sanatçı - Şarkı" ayrılmıyordu). */
const oldCleanTitle = (title: string): string => cleanTitle(title, "");

/**
 * Ses yüksekliği — masaüstünde ffmpeg dosyayı ölçüyor; mobilde YouTube'un kendi
 * ölçümü okunuyor (aynı hedef: −14 LUFS). Tepe değeri YouTube vermiyor →
 * `peakDb: -1` bildiriliyor: `loudness.ts`'in kırpma koruması bu durumda
 * YÜKSELTMEYİ tamamen kapatır, yalnız kısma kalır. Zaten track-player ses
 * seviyesi 1'in üstüne çıkamıyor, yani doğru davranış bu.
 */
async function measureLoudness(args: Args): Promise<{ lufs: number; peakDb: number }> {
  const sourceId = String(args.sourceId ?? "");
  if (!/^[\w-]{11}$/.test(sourceId)) throw new Error("yalnız YouTube parçaları ölçülür");
  const { lufs } = await Extractor.loudness(sourceId);
  return { lufs, peakDb: -1 };
}

const COMMANDS: Record<string, (args: Args) => Promise<unknown>> = {
  music_radio: musicRadio,
  search_youtube: searchYoutube,
  music_genre_pool: musicGenrePool,
  get_lyrics: getLyrics,
  measure_loudness: measureLoudness,
  // Telefon sesi ölçmez; tarz denetimi masaüstünden senkronlanan ölçümlerle çalışır.
  measure_features: async () => null,
};

export async function invoke<T>(cmd: string, args: Args = {}): Promise<T> {
  const fn = COMMANDS[cmd];
  if (!fn) throw new Error(`[tauriShim] mobilde karşılığı olmayan komut: ${cmd}`);
  return (await fn(args)) as T;
}
