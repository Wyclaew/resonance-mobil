# Local download-quality screen (candidate, 2026-12-30)

The download pipeline can fall back to lower-rate formats, and a track marked as downloaded is not fetched again, so a low-quality copy can persist. This screen finds such copies and replaces one with a better file the user picks. It does not change the downloader, look for sources or use the network.

Settings → Playback → Audio quality. Android only; the extractor has no iOS implementation.

## Measurement

- `AudioProbe.kt` reads every encoded audio sample and sums the sizes. Bitrate = sample bytes / duration, so cover art and tags do not inflate it and VBR gives the true average. The bitrate written in the header is never used as evidence.
- If the samples cannot be read to the end, file size / duration is only an upper bound: it can prove "low", never "acceptable".
- If the header duration and the last sample time differ by more than 2 s or 2 %, there is no measurement.
- Stereo thresholds: Opus <64 low, 64–95 borderline, ≥96 normal; AAC/MP3 <96, 96–127, ≥128. Mono, multichannel, unknown codecs and inconsistent rows are "unknown".

## Accepting a replacement

Required: same title and artist tags, duration, channel count and codec; no lower sample rate; at least 24 kbps more; and a successful integrity check. The check reads all samples (truncation, gaps) and decodes 1.5 s at the start, middle and end with a time limit. A missing tag, unknown codec, missing decoder or timeout gives "unknown", which is never accepted. The copy placed in the app folder is checked again before it is used. The user confirms that it is the same recording.

## Limits

- **A low-quality file re-encoded at a higher bitrate passes.** Bitrate cannot reveal it, and such a file does not sound better. Tags do not prove identity either.
- Android decoders may hide damage by outputting silence. A digitally silent middle segment is not accepted, but damage between the three segments can go unnoticed.

## Rollback

- A record per track is stored in `settings` (`local.qualityRollback.<track id>`, not on the sync allowlist) before the file is copied. It protects both files from orphan cleanup with no time limit.
- The cache row changes by compare-and-swap. A stale row, failed check or active track leaves the old file in use and removes only the new copy. If the database outcome is unknown, both files stay and the next visit to the screen reads the real state.
- "Undo" points the row back to the old file. The new file then becomes an ordinary orphan. "Delete old" removes the old copy. Both are refused while the track is playing, prepared as next, or downloading.
- Old file missing or changed in size: no undo, the current file stays. Track re-downloaded: no undo, and the old copy stays until the user deletes it. Download removed by the user: the old copy is deleted too.
- Kept copies use extra storage and are not counted in the storage screen.

## Verification status

Policy, compare-and-swap, crash recovery, undo and cleanup references are covered by Node tests with real SQLite and temporary files. `AudioProbe.kt` type-checks on its own against the Android 36 SDK. The module has not been built with Gradle, and probing, decoding and the screen have not been run on a device. Next: test with synthetic tagged CBR, VBR, cover-art, truncated and corrupted files.

## Öykünücü denemesi (2026-12-30, Android 16, yalnız sentetik ses)

- Tarama: AAC 64, MP3 64, Opus 40, büyük kapaklı AAC 64 ve kesik dosya "düşük"; AAC 112 "orta"; mono "belirsiz"; AAC 192 ve Opus 146 iyi.
- Reddedilenler: ortası rastgele veriyle ya da sıfırla bozulmuş, kesik, kısa, etiketsiz ve yanlış adlı dosyalar.
- Değiştirme AAC, Opus (`.opus`) ve değişken hızlı MP3'te çalıştı. Geri alma, eskiyi silme, eski dosyanın kaybolması, yeniden açılış, çalan ve sıradaki şarkının korunması ile üç günlük temizlik doğrulandı.
- `.webm` dosyası yerine konamaz: Android bu kapsayıcının etiketlerini okuyamıyor. Aynı ses `.opus` olarak seçilebilir.
- Denenmeyen: gerçek telefon, gerçek müzik, büyük kütüphanede tarama süresi, kopyalama sürerken uygulamanın ölmesi (yalnız testte).
