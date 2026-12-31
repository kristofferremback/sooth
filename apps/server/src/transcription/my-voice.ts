import { BYTES_PER_MS } from "@sooth/protocol"
import type { PcmBuffer } from "../pcm"
import { sessionOf } from "./feed"
import type { SpokenWord } from "./session"

// Providers tell voices apart well when people take turns, but with a TV on they often give someone's words to the TV.
// So what counts is also how loud each word is. All of these are in dB, and were tried on made-up conversations.

/** A voice this close to the loudest one can be the same person, whom the provider took for two. */
const SAME_PERSON = 2
/** A new session has new names for voices, and the user may talk softer by then. */
const SAME_PERSON_LATER = 6
/** How far below the loudest words the user's own may be, so that a mumbled sentence stays. */
const OWN_RANGE = 12
/** And how far words may be that the provider heard someone else say. */
const OTHERS_RANGE = 5
/** From here on, a word is no surer to be the user's or not. */
const SURE = 3

/** What it takes to believe that someone else goes on in the middle of a sentence, in words that are sure. */
const SWITCH_COST = 2.5
const SWITCH_COST_AT_PAUSE = 0.8
const PAUSE_MS = 300

/**
 * The loudest words are this part of all there are, within these limits. Without the upper one, a TV would be the loudest
 * once the user has been quiet for long.
 */
const LOUDEST_PART = 0.05
const LOUDEST_MIN_MS = 300
const LOUDEST_MAX_MS = 1_500

const FRAME_MS = 20
const MIN_FRAMES = 3
/** Some providers say that a word ends much too early, so it lasts until the next one, up to this long. */
const WORD_MIN_MS = 350

interface Word extends SpokenWord {
  /** Null when the provider didn't say where the word is. */
  level: number | null
}

interface OwnWordsEvents {
  partial(text: string): void
  final(text: string): void
  /** All finals so far, in place of those that were reported: some were someone else's after all, or weren't. */
  changed(finals: string[]): void
}

/**
 * Keeps only what the loudest person said, who has the microphone. Nobody is recognized: it's only about who is louder
 * within one take. So what the TV says counts until the user says something.
 */
export class MyVoice {
  private readonly finals: { words: Word[]; text: string }[] = []

  constructor(
    private readonly audio: PcmBuffer,
    private readonly events: OwnWordsEvents,
  ) {}

  partial(text: string, words: SpokenWord[] = [{ text }]): void {
    // The provider says where new words are right after this.
    if (text && words.some(({ startMs }) => startMs === undefined)) return
    const measured = this.measure(words)
    const settled = this.finals.flatMap((final) => final.words)
    const isOwn = findOwn([...settled, ...measured])
    this.events.partial(textOf(measured.filter((_, i) => isOwn[settled.length + i])))
  }

  final(text: string, words: SpokenWord[] = [{ text }]): void {
    const added = { words: this.measure(words), text: "" }
    this.finals.push(added)
    if (this.judge(added)) return
    if (added.text) this.events.final(added.text)
    else this.events.partial("")
  }

  /** The provider took one person for two. */
  sameVoice(from: string, to: string): void {
    for (const { words } of this.finals) for (const word of words) if (word.voice === from) word.voice = to
    this.judge()
  }

  /** Whether what was reported before is different now, which it then has said. */
  private judge(added?: { text: string }): boolean {
    const isOwn = findOwn(this.finals.flatMap(({ words }) => words))
    let at = 0
    let changed = false
    for (const final of this.finals) {
      const own = final.words.filter(() => isOwn[at++])
      // The end of what was heard may come without saying where it is.
      const text = textOf(final.words.some(({ level }) => level !== null) ? own : final.words)
      if (final !== added && final.text !== text) changed = true
      final.text = text
    }
    if (changed) this.events.changed(this.finals.map(({ text }) => text).filter(Boolean))
    return changed
  }

  private measure(words: SpokenWord[]): Word[] {
    return words.map((word, i) => {
      const { startMs, endMs } = word
      if (startMs === undefined || endMs === undefined) return { ...word, level: null }
      const nextMs = words[i + 1]?.startMs ?? endMs
      return { ...word, level: this.levelOf(startMs, Math.max(endMs, Math.min(nextMs, startMs + WORD_MIN_MS))) }
    })
  }

  /** Of the louder half, because the rest is mostly the silence between sounds. */
  private levelOf(startMs: number, endMs: number): number | null {
    const from = Math.floor(startMs / FRAME_MS)
    const to = Math.max(from + MIN_FRAMES, Math.ceil(endMs / FRAME_MS))
    const { buffer, byteOffset, byteLength } = this.audio.view(
      from * FRAME_MS * BYTES_PER_MS,
      to * FRAME_MS * BYTES_PER_MS,
    )
    const samples = new Int16Array(buffer, byteOffset, byteLength >> 1)
    const perFrame = (FRAME_MS * BYTES_PER_MS) / 2
    const powers: number[] = []
    for (let at = 0; at + perFrame <= samples.length; at += perFrame) {
      powers.push(samples.subarray(at, at + perFrame).reduce((sum, sample) => sum + sample ** 2, 0) / perFrame)
    }
    if (!powers.length) return null
    const louder = powers.sort((a, b) => b - a).slice(0, Math.max(MIN_FRAMES, powers.length >> 1))
    return 10 * Math.log10(louder.reduce((sum, power) => sum + power, 0) / louder.length + 1)
  }
}

/** Whether each word is the user's: the likeliest story in which people don't change with every word. */
function findOwn(words: Word[]): boolean[] {
  const loudest = levelOfLoudest(words)
  const own = ownVoices(words)
  /** The best score up to a word if it is someone else's and if it is the user's, and who had the word before it then. */
  let scores: [number, number] = [0, 0]
  const before: [number, number][] = []
  words.forEach((word, i) => {
    const range = word.voice !== undefined && own.has(word.voice) ? OWN_RANGE : OTHERS_RANGE
    const sureness = word.level === null ? 0 : clamp((word.level - (loudest - range)) / SURE)
    const cost = i && isPause(words[i - 1]!, word) ? SWITCH_COST_AT_PAUSE : SWITCH_COST
    const [other, user] = scores
    before.push([other >= user - cost ? 0 : 1, user >= other - cost ? 1 : 0])
    scores = [Math.max(other, user - cost) - sureness, Math.max(user, other - cost) + sureness]
  })
  let who = scores[1] >= scores[0] ? 1 : 0
  const isOwn: boolean[] = []
  for (let i = words.length - 1; i >= 0; i--) {
    isOwn[i] = who === 1
    who = before[i]![who]!
  }
  // Someone did say something, so it's better to keep a TV than to lose it all.
  return isOwn.includes(true) ? isOwn : words.map(() => true)
}

function isPause(before: Word, { startMs }: Word): boolean {
  if (/[.!?…—-]$/.test(before.text)) return true
  return startMs !== undefined && before.endMs !== undefined && startMs - before.endMs > PAUSE_MS
}

function levelOfLoudest(words: Word[]): number {
  const heard = words.flatMap(({ level, startMs, endMs }) =>
    level === null ? [] : [{ level, ms: Math.max(MIN_FRAMES * FRAME_MS, endMs! - startMs!) }],
  )
  // One bang isn't how loud someone talks.
  const steady = heard
    .map(({ ms }, i) => ({ ms, level: median(heard.slice(Math.max(0, i - 1), i + 2).map(({ level }) => level)) }))
    .sort((a, b) => b.level - a.level)
  const part = LOUDEST_PART * steady.reduce((sum, { ms }) => sum + ms, 0)
  let left = Math.min(LOUDEST_MAX_MS, Math.max(LOUDEST_MIN_MS, part))
  return (steady.find(({ ms }) => (left -= ms) <= 0) ?? steady.at(-1))?.level ?? 0
}

function ownVoices(words: Word[]): Set<string> {
  const levels = new Map<string, number[]>()
  for (const { voice, level } of words) {
    if (voice === undefined || level === null) continue
    const sameVoice = levels.get(voice)
    if (sameVoice) sameVoice.push(level)
    else levels.set(voice, [level])
  }
  const typical = [...levels].map(([voice, of]) => ({ voice, level: median(of) }))
  const loudest = Math.max(...typical.map(({ level }) => level))
  const isOwn = ({ voice, level }: { voice: string; level: number }) => {
    const session = typical.filter((other) => sessionOf(other.voice) === sessionOf(voice))
    const loudestInSession = Math.max(...session.map(({ level }) => level))
    return level >= loudestInSession - SAME_PERSON && loudestInSession >= loudest - SAME_PERSON_LATER
  }
  return new Set(typical.filter(isOwn).map(({ voice }) => voice))
}

const textOf = (words: Word[]) =>
  words
    .map(({ text }) => text)
    .join("")
    .trim()
const clamp = (value: number) => Math.max(-1, Math.min(1, value))

function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}
