package build.seer.sooth.take

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.ShortBuffer
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

/** How many of the slower samples the filter looks at. */
private const val WIDTH = 16

/** Of what the slower rate can have, so that nothing above it folds back into the voice. */
private const val PASS = 0.9

/** Turns s16 audio that comes in pieces, at [factor] times the rate the server wants, into mono s16le at that rate. */
class Downsampler(private val factor: Int, private val channels: Int) {
    private val filter = lowPass(factor)
    private var waiting = FloatArray(filter.size / 2)

    fun add(samples: ShortBuffer): ByteArray {
        val added = FloatArray(samples.remaining() / channels) {
            var sum = 0f
            repeat(channels) { sum += samples.get() }
            sum / channels
        }
        return take(waiting + added)
    }

    /** What the filter was still waiting to hear the rest of. */
    fun end(): ByteArray = take(waiting + FloatArray(filter.size / 2))

    private fun take(audio: FloatArray): ByteArray {
        val count = if (audio.size < filter.size) 0 else (audio.size - filter.size) / factor + 1
        val out = ByteBuffer.allocate(count * 2).order(ByteOrder.LITTLE_ENDIAN)
        repeat(count) { i ->
            var sum = 0f
            for (j in filter.indices) sum += filter[j] * audio[i * factor + j]
            out.putShort(sum.roundToInt().coerceIn(-32768, 32767).toShort())
        }
        waiting = audio.copyOfRange(count * factor, audio.size)
        return out.array()
    }
}

/** A sinc in a Hann window. */
private fun lowPass(factor: Int): FloatArray {
    val cutoff = PASS / factor
    val size = WIDTH * factor + 1
    val taps = DoubleArray(size) { i ->
        val x = i - (size - 1) / 2.0
        val sinc = if (x == 0.0) cutoff else sin(PI * cutoff * x) / (PI * x)
        sinc * (0.5 + 0.5 * cos(2 * PI * x / (size - 1)))
    }
    val sum = taps.sum()
    return FloatArray(size) { (taps[it] / sum).toFloat() }
}
