package build.seer.sooth

import build.seer.sooth.take.SAMPLE_RATE
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

// `voice.ts` in the desktop app is the same, so change both.

/** What is quiet and what is loud, in decibels. */
private const val QUIET_DB = -52f
private const val LOUD_DB = -18f

/** The time between two pulses of the highest and the deepest voice, 400 and 70 Hz, in samples. */
private const val SHORTEST = 40
private const val LONGEST = 229

/** How many samples are compared with the ones before them. */
private const val COMPARED = 400

/** How much a voice repeats itself, from 0 to 1. Noise doesn't, and noise around a voice makes it less. */
private const val REPEATS = 0.5f

/** Something that repeats itself almost as well after a shorter time than any voice does is a beep. */
private const val BEEP = 29
private const val AS_WELL = 0.88f

/** A single tone is its own opposite after half a wave. A voice is many tones. */
private const val OPPOSITE = -0.93f

/** A knock can ring like a voice, but not for this long. */
private const val CERTAIN_MS = 60

/** The mouth doesn't close for an s or a t, which have no voice in them. */
private const val HOLD_MS = 140

/** 20 ms. */
private const val STEP = SAMPLE_RATE / 50
private const val STEP_MS = 20

/** How loud someone talks. Every other sound counts as silence. */
class Voice {
    private val recent = FloatArray(LONGEST + COMPARED)
    private var last = 0f
    private var high = 0f
    private var low = 0f
    private var voicedMs = 0
    private var unvoicedMs = HOLD_MS

    /** From 0 to 1, for the loudest part of a frame that follows on the one before. */
    fun level(frame: ByteArray): Float {
        val samples = FloatArray(frame.size / 2) { i ->
            ((frame[2 * i].toInt() and 0xff) or (frame[2 * i + 1].toInt() shl 8)) / 32768f
        }
        return (0..samples.size - STEP step STEP).maxOf { step(samples, it) }
    }

    private fun step(samples: FloatArray, from: Int): Float {
        recent.copyInto(recent, 0, STEP)
        var power = 0f
        for (i in 0 until STEP) {
            val sample = samples[from + i]
            power += sample * sample / STEP
            recent[recent.size - STEP + i] = filter(sample)
        }
        val decibels = 10 * log10(power + 1e-10f)
        voicedMs = if (decibels > QUIET_DB && isVoiced()) voicedMs + STEP_MS else 0
        unvoicedMs = if (voicedMs >= CERTAIN_MS) 0 else unvoicedMs + STEP_MS
        if (unvoicedMs > HOLD_MS) return 0f
        return ((decibels - QUIET_DB) / (LOUD_DB - QUIET_DB)).coerceIn(0f, 1f)
    }

    /** Keeps what is between about 200 and 900 Hz: voices are strongest there, and engines and wind are below it. */
    private fun filter(sample: Float): Float {
        high = 0.925f * (high + sample - last)
        last = sample
        low += 0.3f * (high - low)
        return low
    }

    private fun isVoiced(): Boolean {
        var voice = 0f
        var beep = 0f
        var lowest = 1f
        var before = 1f
        var isPastDip = false
        for (distance in 1..LONGEST) {
            val alike = alike(distance)
            lowest = min(lowest, alike)
            // Every sound is like itself a moment ago, so it only counts from where that is over.
            if (alike > before && before < REPEATS) isPastDip = true
            before = alike
            if (isPastDip && distance < BEEP) beep = max(beep, alike)
            if (isPastDip && distance >= SHORTEST) voice = max(voice, alike)
        }
        return voice > REPEATS && beep < voice * AS_WELL && lowest > OPPOSITE
    }

    /** How much the sound is like what it was so many samples ago, from -1 for its opposite to 1 for the same. */
    private fun alike(distance: Int): Float {
        var product = 0f
        var now = 1e-9f
        var then = 1e-9f
        for (i in LONGEST until recent.size) {
            val a = recent[i]
            val b = recent[i - distance]
            product += a * b
            now += a * a
            then += b * b
        }
        return product / sqrt(now * then)
    }
}
