package com.resonance.extractor

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.os.SystemClock
import java.io.File
import java.nio.ByteBuffer

/**
 * Cihazdaki tek bir ses dosyasının ölçümü. Ağ yok, dosyaya yazma yok.
 *
 * NEDEN ÖRNEKLER SAYILIYOR: başlıktaki bit hızı yanlış olabiliyor (160 yazıp 64 taşıyan
 * dosya) ve dosya boyutu gömülü kapakla şişiyor. Ses örneklerinin toplamı ikisinden de
 * etkilenmez, değişken bit hızında da gerçek ortalamayı verir.
 */
object AudioProbe {
    private const val WALK_LIMIT_MS = 20_000L
    private const val DECODE_LIMIT_MS = 15_000L
    private const val SEGMENT_US = 1_500_000L
    private const val DEQUEUE_US = 10_000L
    private const val MIN_BUFFER = 1 shl 20
    private const val MAX_BUFFER = 8 shl 20
    /** Bitişik iki örnek arasında bundan uzun boşluk = dosyanın ortası eksik. */
    private const val MAX_GAP_US = 2_000_000L

    private const val OK = "ok"
    private const val FAILED = "failed"
    private const val UNKNOWN = "unknown"

    private class Walk(val complete: Boolean, val bytes: Long, val lastUs: Long, val maxGapUs: Long)

    /** `verify`: ayrıca baş, orta ve son kısmı gerçekten çözer. */
    fun probe(file: File, verify: Boolean): Map<String, Any?> {
        val extractor = MediaExtractor()
        val retriever = MediaMetadataRetriever()
        try {
            extractor.setDataSource(file.path)
            val formats = (0 until extractor.trackCount).map { extractor.getTrackFormat(it) }
            val audio = formats.indices.filter { mimeOf(formats[it]).startsWith("audio/") }
            require(audio.size == 1 && formats.none { mimeOf(it).startsWith("video/") }) { "tek ses izi bekleniyordu" }
            val format = formats[audio.single()]
            extractor.selectTrack(audio.single())
            retriever.setDataSource(file.path)

            val durationUs = longOf(format, MediaFormat.KEY_DURATION)
                ?: retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()?.times(1000L)
                ?: 0L
            val buffer = ByteBuffer.allocateDirect(
                (intOf(format, MediaFormat.KEY_MAX_INPUT_SIZE) ?: 0).coerceIn(MIN_BUFFER, MAX_BUFFER)
            )
            val walk = runCatching { walk(extractor, buffer) }.getOrNull()
            val measured = walk?.takeIf { it.complete && it.bytes > 0 }
            val integrity = when {
                !verify -> UNKNOWN
                walk == null -> FAILED
                measured == null -> if (walk.complete) FAILED else UNKNOWN
                isTruncated(measured, durationUs) -> FAILED
                else -> decodeCheck(extractor, format, buffer, measured.lastUs)
            }
            return mapOf(
                "mime" to mimeOf(format),
                "durationMs" to durationUs / 1000L,
                "audioMs" to measured?.let { it.lastUs / 1000L },
                "audioBytes" to measured?.bytes,
                "bitrateKbps" to intOf(format, MediaFormat.KEY_BIT_RATE)?.takeIf { it > 0 }?.let { it / 1000.0 },
                "sampleRate" to intOf(format, MediaFormat.KEY_SAMPLE_RATE),
                "channels" to intOf(format, MediaFormat.KEY_CHANNEL_COUNT),
                "bytes" to file.length(),
                "title" to retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE),
                "artist" to retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST),
                "integrity" to integrity
            )
        } finally {
            extractor.release()
            retriever.release()
        }
    }

    private fun mimeOf(format: MediaFormat) = format.getString(MediaFormat.KEY_MIME) ?: ""

    private fun intOf(format: MediaFormat, key: String): Int? =
        if (format.containsKey(key)) format.getInteger(key) else null

    private fun longOf(format: MediaFormat, key: String): Long? =
        if (format.containsKey(key)) format.getLong(key) else null

    /** Bütün ses örneklerini okur (çözmeden). Kesik dosyada örnekler süreden önce biter. */
    private fun walk(extractor: MediaExtractor, buffer: ByteBuffer): Walk {
        val deadline = SystemClock.elapsedRealtime() + WALK_LIMIT_MS
        var bytes = 0L
        var last = -1L
        var gap = 0L
        while (true) {
            if (SystemClock.elapsedRealtime() > deadline) return Walk(false, bytes, last, gap)
            val size = extractor.readSampleData(buffer, 0)
            if (size < 0) break
            val at = extractor.sampleTime
            if (last >= 0) gap = maxOf(gap, at - last)
            last = maxOf(last, at)
            bytes += size
            if (!extractor.advance()) break
        }
        return Walk(true, bytes, last, gap)
    }

    private fun isTruncated(walk: Walk, durationUs: Long): Boolean {
        if (walk.maxGapUs > MAX_GAP_US) return true
        return durationUs <= 0 || walk.lastUs < durationUs - maxOf(2_000_000L, durationUs / 50)
    }

    private fun decodeCheck(extractor: MediaExtractor, format: MediaFormat, buffer: ByteBuffer, lastUs: Long): String {
        val deadline = SystemClock.elapsedRealtime() + DECODE_LIMIT_MS
        val starts = listOf(0L, lastUs / 2, maxOf(0L, lastUs - SEGMENT_US))
        for ((i, start) in starts.withIndex()) {
            // Çözücüler bozuk veriyi hata vermeden sessizlikle doldurabiliyor: ortadaki
            // parça tam sıfırsa dosya doğrulanmış sayılmaz. Baş ve son gerçekten sessiz olabilir.
            val result = decodeSegment(extractor, format, buffer, start, mustSound = i == 1, deadline = deadline)
            if (result != OK) return result
        }
        return OK
    }

    private fun decodeSegment(
        extractor: MediaExtractor,
        format: MediaFormat,
        buffer: ByteBuffer,
        startUs: Long,
        mustSound: Boolean,
        deadline: Long
    ): String {
        val codec = try {
            MediaCodec.createDecoderByType(mimeOf(format))
        } catch (e: Exception) {
            return UNKNOWN // bu cihazda çözücü yok
        }
        try {
            try {
                codec.configure(format, null, null, 0)
                codec.start()
            } catch (e: Exception) {
                return UNKNOWN
            }
            extractor.seekTo(startUs, MediaExtractor.SEEK_TO_CLOSEST_SYNC)
            val info = MediaCodec.BufferInfo()
            var firstUs = -1L
            var fedUs = 0L
            var inputDone = false
            var outUs = 0.0
            var sounded = false
            while (true) {
                if (SystemClock.elapsedRealtime() > deadline) return UNKNOWN
                if (!inputDone) {
                    val index = codec.dequeueInputBuffer(DEQUEUE_US)
                    if (index >= 0) {
                        val size = extractor.readSampleData(buffer, 0)
                        val at = extractor.sampleTime
                        if (size < 0 || (firstUs >= 0 && at - firstUs > SEGMENT_US)) {
                            codec.queueInputBuffer(index, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            inputDone = true
                        } else {
                            if (firstUs < 0) firstUs = at
                            fedUs = at - firstUs
                            val input = codec.getInputBuffer(index) ?: return FAILED
                            input.clear()
                            if (size > input.capacity()) return UNKNOWN
                            buffer.position(0)
                            buffer.limit(size)
                            input.put(buffer)
                            buffer.clear()
                            codec.queueInputBuffer(index, 0, size, at, 0)
                            extractor.advance()
                        }
                    }
                }
                val out = codec.dequeueOutputBuffer(info, DEQUEUE_US)
                if (out < 0) continue // biçim değişti ya da henüz çıktı yok
                if (info.size > 0) {
                    val pcm = codec.getOutputBuffer(out) ?: return FAILED
                    outUs += pcmUs(codec.outputFormat, info.size)
                    if (!sounded) sounded = hasSound(pcm, info.offset, info.size)
                }
                val end = info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
                codec.releaseOutputBuffer(out, false)
                if (end) break
            }
            // Beslenen sürenin en az yarısı çıkmalı (çözücü gecikmesi ve baş kırpma payı).
            if (firstUs < 0 || outUs <= 0.0 || outUs < fedUs * 0.5) return FAILED
            return if (mustSound && !sounded) UNKNOWN else OK
        } catch (e: Exception) {
            return FAILED // bozuk veri: çözücü ya da okuyucu hata verdi
        } finally {
            codec.release()
        }
    }

    private fun pcmUs(format: MediaFormat, bytes: Int): Double {
        val rate = intOf(format, MediaFormat.KEY_SAMPLE_RATE) ?: return 0.0
        val channels = intOf(format, MediaFormat.KEY_CHANNEL_COUNT) ?: return 0.0
        val width = if (intOf(format, MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT) 4 else 2
        if (rate <= 0 || channels <= 0) return 0.0
        return bytes * 1_000_000.0 / (width.toDouble() * channels * rate)
    }

    private fun hasSound(pcm: ByteBuffer, offset: Int, size: Int): Boolean {
        for (i in offset until offset + size) if (pcm.get(i).toInt() != 0) return true
        return false
    }
}
