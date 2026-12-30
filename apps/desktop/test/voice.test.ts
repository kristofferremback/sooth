import { expect, test } from "bun:test"
import { Voice } from "../src/stone/voice"

const RATE = 16_000
const STEP = 320

/** Two seconds of a sound, at a normal volume. */
function sound(at: (seconds: number) => number): Float32Array {
  const samples = Float32Array.from({ length: 2 * RATE }, (_, i) => at(i / RATE))
  const power = samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length
  return samples.map((sample) => (sample * 0.05) / Math.sqrt(power))
}

const mix = (a: Float32Array, b: Float32Array) => a.map((sample, i) => sample + b[i]!)

const tone = (hertz: number) => (seconds: number) => Math.sin(2 * Math.PI * hertz * seconds)

/** An "ah": pulses that wander a little in pitch, in a mouth that rings at 700 and 1,100 Hz. */
function vowel(hertz: number): Float32Array {
  let [phase, since] = [0, 0]
  return sound((seconds) => {
    phase += (hertz * (1 + 0.05 * tone(3)(seconds))) / RATE
    since = phase >= 1 ? 0 : since + 1 / RATE
    phase %= 1
    return Math.exp(-since * 400) * (tone(700)(since) + 0.6 * tone(1_100)(since))
  })
}

let seed = 1
const noise = () => (seed = (seed * 16_807) % 0x7fffffff) / 0x3fffffff - 1

/** How much of the time the mouth is open. */
function openFor(samples: Float32Array): number {
  const voice = new Voice()
  const levels = Array.from({ length: samples.length / STEP }, (_, i) =>
    voice.level(samples.subarray(i * STEP, (i + 1) * STEP)),
  )
  return levels.filter((level) => level > 0.1).length / levels.length
}

test.each([
  ["a deep voice", vowel(90)],
  ["a high voice", vowel(280)],
  [
    "a voice in noise",
    mix(
      vowel(130),
      sound(noise).map((sample) => sample / 3),
    ),
  ],
  [
    "a voice beside a beep",
    mix(
      vowel(130),
      sound(tone(1_000)).map((sample) => sample / 2),
    ),
  ],
])("should open the mouth for %s", (_, samples) => {
  expect(openFor(samples)).toBeGreaterThan(0.9)
})

test.each([
  ["silence", new Float32Array(2 * RATE)],
  ["noise", sound(noise)],
  ["a truck that backs up", sound((seconds) => (seconds % 1 < 0.5 ? Math.sign(tone(1_250)(seconds)) : 0))],
  ["a low beep", sound(tone(350))],
  ["an engine", sound((seconds) => tone(32)(seconds) + tone(64)(seconds) + tone(96)(seconds) + 0.3 * noise())],
  ["a jackhammer", sound((seconds) => noise() * Math.exp(-(seconds % 0.045) * 120))],
  ["knocks", sound((seconds) => tone(310)(seconds % 0.7) * Math.exp(-(seconds % 0.7) * 25))],
])("should keep the mouth closed for %s", (_, samples) => {
  expect(openFor(samples)).toBe(0)
})
