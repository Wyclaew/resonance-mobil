// Ses yükselticinin sınırlayıcısı, sentetik sesle. Çalıştır: scripts/test-limiter.sh
import com.doublesymmetry.kotlinaudio.boost.BoostLimiter
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.random.Random

const val RATE = 48_000

fun check(name: String, ok: Boolean, detail: String = "") {
    println("${if (ok) "✔" else "✘"} $name $detail")
    if (!ok) kotlin.system.exitProcess(1)
}

fun stereo(frames: Int, f: (Int, Int) -> Double) =
    ShortArray(frames * 2) { (f(it / 2, it % 2).coerceIn(-1.0, 1.0) * 32767).toInt().toShort() }

fun tone(frames: Int, level: Double, hz: Double = 440.0) =
    stereo(frames) { i, _ -> level * sin(2 * PI * hz * i / RATE) }

/** Media3 gibi parça parça verir; sonda kalan kareleri boşaltır. */
fun run(x: ShortArray, gain: Float, chunk: Int = 1024, l: BoostLimiter = BoostLimiter(RATE, 2).apply { jumpTo(gain) }): ShortArray {
    val out = ArrayList<Short>(x.size)
    fun feed(part: ShortArray) {
        val buf = ShortArray(part.size)
        val n = l.process(part, buf, part.size / 2, gain)
        for (k in 0 until n * 2) out.add(buf[k])
    }
    var at = 0
    while (at < x.size) {
        val end = minOf(x.size, at + chunk * 2)
        feed(x.copyOfRange(at, end))
        at = end
    }
    feed(ShortArray(l.pending * 2))
    return out.toShortArray()
}

fun peak(x: ShortArray) = x.maxOf { abs(it.toInt()) } / 32768.0
fun rms(x: ShortArray) = sqrt(x.sumOf { (it / 32768.0) * (it / 32768.0) } / x.size)
fun db(v: Double) = 20 * log10(v)

fun main() {
    val limit = BoostLimiter.CEILING + 1.0 / 32768
    val quiet = tone(RATE, 0.2)
    val up = run(quiet, 2f)
    check("kare sayısı korunur", up.size == quiet.size)
    check("sessiz ses tam +6 dB, bozulmadan", up.indices.all { abs(up[it] - quiet[it] * 2) <= 1 }, "%.2f dB".format(db(rms(up) / rms(quiet))))

    val loud = run(tone(RATE, 1.0), 2f)
    check("tam ölçekli ton tavanı aşmaz", peak(loud) <= limit, "tepe %.3f".format(peak(loud)))
    // Kırpılmış sinüsün 3. harmoniği çok yüksektir; sınırlayıcı dalgayı eğmemeli.
    fun bin(x: ShortArray, hz: Double): Double {
        var re = 0.0; var im = 0.0
        val from = RATE / 2; val n = RATE / 4
        for (i in 0 until n) { val a = 2 * PI * hz * i / RATE; val v = x[(from + i) * 2] / 32768.0; re += v * Math.cos(a); im += v * sin(a) }
        return sqrt(re * re + im * im)
    }
    val h3 = db(bin(loud, 1320.0) / bin(loud, 440.0))
    val clipped = db(bin(tone(RATE, 2.0), 1320.0) / bin(tone(RATE, 2.0), 440.0))
    check("3. harmonik düz kırpmadan en az 25 dB düşük", h3 < clipped - 25, "%.1f dB, kırpma %.1f dB".format(h3, clipped))

    val r = Random(7)
    val noise = stereo(RATE * 2) { _, _ -> r.nextDouble(-1.0, 1.0) }
    val clicks = stereo(RATE) { i, c -> if (i % 4801 == 0 && c == 0) 1.0 else 0.05 * sin(i * 0.1) }
    val bursts = stereo(RATE) { i, _ -> if (i / 4000 % 2 == 0) 0.05 else r.nextDouble(-1.0, 1.0) }
    for ((n, x) in listOf("gürültü" to noise, "tek örnek vuruş" to clicks, "ani patlama" to bursts))
        for (g in listOf(1.413f, 2f)) check("$n ×$g tavanın altında", peak(run(x, g)) <= limit)

    val a = run(noise, 2f, 1024); val b = run(noise, 2f, 77)
    check("sonuç parça boyuna bağlı değil", a.contentEquals(b))

    val mid = tone(RATE, 0.5)
    check("birim kazançta sığan ses birebir", run(mid, 1f).contentEquals(mid))

    // Parça sınırı: yeni kazanç tam sınır karesinde başlar, önceki parçanın kuyruğuna taşmaz.
    val l = BoostLimiter(RATE, 2).apply { jumpTo(1f) }
    val one = stereo(4000) { _, _ -> 0.2 }
    val buf = ShortArray(8000)
    val joined = ArrayList<Short>()
    var n = l.process(one, buf, 4000, 1f); for (k in 0 until n * 2) joined.add(buf[k])
    l.jumpTo(2f)
    n = l.process(one, buf, 4000, 2f); for (k in 0 until n * 2) joined.add(buf[k])
    check("parça sınırı örnek kesinliğinde", joined[3999 * 2] == one[0] && abs(joined[4000 * 2] - one[0] * 2) <= 1)

    val big = stereo(RATE * 60) { i, _ -> 0.9 * sin(i * 0.05) }
    val lim = BoostLimiter(RATE, 2); val o = ShortArray(big.size)
    val t0 = System.nanoTime(); lim.process(big, o, RATE * 60, 2f)
    println("ℹ 60 sn ses ${(System.nanoTime() - t0) / 1_000_000} ms'de işlendi (Mac JVM)")
}
