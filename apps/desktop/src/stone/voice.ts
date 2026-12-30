/** `Voice.kt` in the Android app is the same, so change both. */
const RATE = 16_000
/** What is quiet and what is loud, in decibels. */
const [QUIET_DB, LOUD_DB] = [-52, -18]
/** The time between two pulses of the highest and the deepest voice, 400 and 70 Hz, in samples. */
const [SHORTEST, LONGEST] = [40, 229]
/** How many samples are compared with the ones before them. */
const COMPARED = 400
/** How much a voice repeats itself, from 0 to 1. Noise doesn't, and noise around a voice makes it less. */
const REPEATS = 0.5
/** Something that repeats itself almost as well after a shorter time than any voice does is a beep. */
const [BEEP, AS_WELL] = [29, 0.88]
/** A single tone is its own opposite after half a wave. A voice is many tones. */
const OPPOSITE = -0.93
/** A knock can ring like a voice, but not for this long. */
const CERTAIN_MS = 60
/** The mouth doesn't close for an s or a t, which have no voice in them. */
const HOLD_MS = 140

/** How loud someone talks. Every other sound counts as silence. */
export class Voice {
  private readonly recent = new Float32Array(LONGEST + COMPARED)
  private last = 0
  private high = 0
  private low = 0
  private voicedMs = 0
  private unvoicedMs = HOLD_MS

  /** From 0 to 1, for the 20 ms that follow on the ones before. */
  level(samples: Float32Array): number {
    this.recent.copyWithin(0, samples.length)
    this.recent.set(
      samples.map((sample) => this.filter(sample)),
      this.recent.length - samples.length,
    )
    const ms = (samples.length / RATE) * 1_000
    const power = samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length
    const decibels = 10 * Math.log10(power + 1e-10)
    this.voicedMs = decibels > QUIET_DB && this.isVoiced() ? this.voicedMs + ms : 0
    this.unvoicedMs = this.voicedMs >= CERTAIN_MS ? 0 : this.unvoicedMs + ms
    if (this.unvoicedMs > HOLD_MS) return 0
    return Math.max(0, Math.min(1, (decibels - QUIET_DB) / (LOUD_DB - QUIET_DB)))
  }

  /** Keeps what is between about 200 and 900 Hz: voices are strongest there, and engines and wind are below it. */
  private filter(sample: number): number {
    this.high = 0.925 * (this.high + sample - this.last)
    this.last = sample
    this.low += 0.3 * (this.high - this.low)
    return this.low
  }

  private isVoiced(): boolean {
    let [voice, beep, lowest] = [0, 0, 1]
    let before = 1
    let isPastDip = false
    for (let distance = 1; distance <= LONGEST; distance++) {
      const alike = this.alike(distance)
      lowest = Math.min(lowest, alike)
      // Every sound is like itself a moment ago, so it only counts from where that is over.
      isPastDip ||= alike > before && before < REPEATS
      before = alike
      if (isPastDip && distance < BEEP) beep = Math.max(beep, alike)
      if (isPastDip && distance >= SHORTEST) voice = Math.max(voice, alike)
    }
    return voice > REPEATS && beep < voice * AS_WELL && lowest > OPPOSITE
  }

  /** How much the sound is like what it was so many samples ago, from -1 for its opposite to 1 for the same. */
  private alike(distance: number): number {
    let [product, now, then] = [0, 1e-9, 1e-9]
    for (let i = LONGEST; i < this.recent.length; i++) {
      const [a, b] = [this.recent[i]!, this.recent[i - distance]!]
      product += a * b
      now += a * a
      then += b * b
    }
    return product / Math.sqrt(now * then)
  }
}
