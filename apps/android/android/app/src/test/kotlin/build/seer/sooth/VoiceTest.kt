package build.seer.sooth

import build.seer.sooth.take.FRAME_BYTES
import build.seer.sooth.take.SAMPLE_RATE
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.sign
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.random.Random

/** With the sounds of `voice.test.ts` in the desktop app. */
class VoiceTest {
    private val random = Random(1)

    @Test
    fun `opens the mouth for voices`() {
        for (hertz in listOf(90.0, 130.0, 280.0)) {
            val open = openFor(vowel(hertz))
            assertTrue("$hertz Hz: $open", open > 0.9)
        }
        val inNoise = openFor(vowel(130.0).zip(sound { noise() }) { a, b -> a + b / 3 })
        assertTrue("In noise: $inNoise", inNoise > 0.9)
    }

    @Test
    fun `keeps the mouth closed for other sounds`() {
        val others = mapOf(
            "silence" to List(2 * SAMPLE_RATE) { 0.0 },
            "noise" to sound { noise() },
            "a truck that backs up" to sound { if (it % 1 < 0.5) sign(tone(1250.0, it)) else 0.0 },
            "a low beep" to sound { tone(350.0, it) },
            "an engine" to sound { tone(32.0, it) + tone(64.0, it) + tone(96.0, it) + 0.3 * noise() },
            "knocks" to sound { tone(310.0, it % 0.7) * exp(-(it % 0.7) * 25) },
        )
        for ((name, samples) in others) assertEquals(name, 0.0, openFor(samples), 0.0)
    }

    private fun noise() = random.nextDouble(-1.0, 1.0)

    private fun tone(hertz: Double, seconds: Double) = sin(2 * PI * hertz * seconds)

    /** Two seconds of a sound, at a normal volume. */
    private fun sound(at: (seconds: Double) -> Double): List<Double> {
        val samples = List(2 * SAMPLE_RATE) { at(it.toDouble() / SAMPLE_RATE) }
        val loudness = sqrt(samples.sumOf { it * it } / samples.size)
        return samples.map { it * 0.05 / loudness }
    }

    /** An "ah": pulses that wander a little in pitch, in a mouth that rings at 700 and 1,100 Hz. */
    private fun vowel(hertz: Double): List<Double> {
        var phase = 0.0
        var since = 0.0
        return sound { seconds ->
            phase += hertz * (1 + 0.05 * tone(3.0, seconds)) / SAMPLE_RATE
            since = if (phase >= 1) 0.0 else since + 1.0 / SAMPLE_RATE
            phase %= 1
            exp(-since * 400) * (tone(700.0, since) + 0.6 * tone(1100.0, since))
        }
    }

    /** How much of the time the mouth is open. */
    private fun openFor(samples: List<Double>): Double {
        val voice = Voice()
        val levels = samples.chunked(FRAME_BYTES / 2) { part ->
            val frame = ByteArray(FRAME_BYTES)
            part.forEachIndexed { i, sample ->
                val value = (sample * Short.MAX_VALUE).toInt()
                frame[2 * i] = value.toByte()
                frame[2 * i + 1] = (value shr 8).toByte()
            }
            voice.level(frame)
        }
        return levels.count { it > 0.1 }.toDouble() / levels.size
    }
}
