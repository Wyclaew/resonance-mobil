/**
 * Uzun listelerin yerleşim hesabı: satır yüksekliği, kaydırma konumu, tutamaç.
 * Saf fonksiyonlar (yan etkisiz, içe aktarımsız); testleri `test/listLayout.test.mjs`.
 */

/**
 * Parça satırının ölçüleri. ⚠️ `TrackRow` yüksekliğini BURADAN alır; satırın
 * yazı boyutu, kapağı ya da boşlukları değişirse burası da değişmeli.
 * NativeWind'in kök boyutu telefonda 14 → `py-2` = 7, `mt-0.5` = 1,75.
 */
const ROW_MIN = 62;
const ROW_PADDING = 14;
const ARTWORK = 46;
const LINE_GAP = 1.75;
const TITLE_SIZE = 15;
const ARTIST_SIZE = 12;
const NOTE_SIZE = 10;
/** Yazı tipi kutusu / punto (ttf `head` tablosu: Inter 1,441 · JetBrains Mono 1,32). */
const INTER_BOX = 1.45;
const MONO_BOX = 1.32;

/**
 * Satır yüksekliği. Yazı ölçeği büyüyünce metin sütunu kapağı geçer ve satır uzar.
 * Android 14+ büyük yazıyı ölçekten daha AZ büyütür; doğrusal hesap üst sınırdır,
 * yani metin kesilmez.
 */
export function trackRowHeight(fontScale: number, hasNote = false): number {
  const scale = Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1;
  const text =
    TITLE_SIZE * INTER_BOX * scale +
    LINE_GAP +
    ARTIST_SIZE * INTER_BOX * scale +
    (hasNote ? LINE_GAP + NOTE_SIZE * MONO_BOX * scale : 0);
  return Math.max(ROW_MIN, Math.ceil(ROW_PADDING + Math.max(ARTWORK, text)));
}

/** Eşit yükseklikte satırlardan oluşan liste; başlık satırların üstünde yer kaplar. */
export interface ListLayout {
  header: number;
  row: number;
  count: number;
}

export function rowOffset(l: ListLayout, index: number): number {
  return l.header + l.row * index;
}

/** Verilen içerik konumundaki satır. Başlıkta ilk, liste sonrasında son satır; boş listede -1. */
export function indexAt(l: ListLayout, offset: number): number {
  if (l.count <= 0 || l.row <= 0) return -1;
  return Math.min(l.count - 1, Math.max(0, Math.floor((offset - l.header) / l.row)));
}

/** Satırı görünür alanın üst üçte birine getiren konum (listenin uçlarını aşmaz). */
export function offsetToShow(l: ListLayout, index: number, viewport: number, content: number): number {
  const wanted = rowOffset(l, index) - viewport / 3;
  return Math.min(Math.max(0, content - viewport), Math.max(0, wanted));
}

/** Kaydırma oranı (0..1). Arayüz iş parçacığında da çalışır. */
export function scrollRatio(y: number, viewport: number, content: number): number {
  "worklet";
  const max = content - viewport;
  return max > 0 ? Math.min(1, Math.max(0, y / max)) : 0;
}

/** Tutamaç yalnız gerçekten uzun listede görünür: içerik en az bu kadar ekran boyu. */
const LONG_LIST_SCREENS = 3;
export function isLongList(viewport: number, content: number): boolean {
  return viewport > 0 && content > viewport * LONG_LIST_SCREENS;
}
