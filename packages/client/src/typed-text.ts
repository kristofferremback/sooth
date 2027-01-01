import { CONTEXT_TEXT_MAX, type Correction } from "@sooth/protocol"
import { CORRECTED_SENTENCE_MAX, WORD_MAX_LENGTH } from "@sooth/protocol/models"
import { splitWords } from "@sooth/protocol/writing"
import { matchWords } from "./diff"

/** The text of a field, on both sides of the cursor. */
export interface Field {
  before: string
  after: string
}

export type Change = Omit<Correction, "cleanupModel">

/** Someone who changes more than this at once says something else. */
const CHANGED_WORDS_MAX = 3
/** A change that stays like it is for this long is done. */
const DONE_AFTER_MS = 1_500
/** On each side of a change. */
const SENTENCE_WORDS_MAX = 25

const PUNCTUATION = "\\s.,:;!?…\"'“”„‘’«»()[\\]*_\u3001-\u3003\u3008-\u3011・\uff01-\uff0f\uff1a-\uff20،؛؟।"
const AROUND = new RegExp(`^[${PUNCTUATION}]+|[${PUNCTUATION}]+$`, "g")
const ENDS_IN_WORD = new RegExp(`[^${PUNCTUATION}]$`)
/** Devices read only so much of a long field, which may start and end in the middle of a word. */
const whole = ({ before, after }: Field): Field => ({
  before: before.length < CONTEXT_TEXT_MAX || /^\s/.test(before) ? before : before.slice(splitWords(before)[0]!.length),
  after:
    after.length < CONTEXT_TEXT_MAX || /\s$/.test(after) ? after : after.slice(0, -splitWords(after).at(-1)!.length),
})
const joined = (words: string[]) => words.join("").trim().replace(/\s+/g, " ")
const bare = (text: string) => text.replace(AROUND, "")
const endsSentence = (word: string) => /[.!?…。！？؟।]["'”’)」』]*\s*$/.test(word)
const hasLetter = (word: string) => /\p{L}/u.test(word)
/** Punctuation can change without making another word of it. */
const match = (a: string[], b: string[]) => matchWords(a.map(bare), b.map(bare))

/**
 * A text that Sooth typed, for as long as someone can still correct it. Finds the few words they put in the place of
 * others. The Android app does the same in TypedText.kt.
 */
export class TypedText {
  /** Each change that is in the text now, and since when. */
  private seen = new Map<string, { change: Change; since: number; again: boolean }>()
  private readonly told = new Set<string>()

  private constructor(
    /** What the field had when the text was new. */
    private readonly words: string[],
    /** Where the text is in it. */
    private readonly from: number,
    private readonly to: number,
  ) {}

  /** Right after typing, with the cursor behind the text. Null when it isn't there. */
  static find(text: string, field: Field): TypedText | null {
    const { before, after } = whole(field)
    const typed = splitWords(text)
    const words = splitWords(before)
    // Backwards, or what was there already could pass for the beginning of it.
    const spoken = typed.filter(hasLetter)
    const there = match(spoken.toReversed(), words.slice(-typed.length).toReversed())
    // Some apps make something else of a list or a link.
    if (!there.length || there.length * 2 < Math.min(spoken.length, words.length)) return null
    return new TypedText([...words, ...splitWords(after)], words.length - 1 - there.at(-1)![1], words.length)
  }

  /** What was changed and is done, once each. Null when the text is gone: then `left` has the rest. */
  look(field: Field, now: number): Change[] | null {
    const { before, after } = whole(field)
    const words = splitWords(before + after)
    const pairs = match(this.words, words)
    const kept = pairs.filter(([i]) => i >= this.from && i < this.to)
    if (!kept.length || kept.length * 2 < this.to - this.from) return null
    const text = [kept[0]![1], kept.at(-1)![1] + 1] as const
    // Behind a full stop, the word before it is done.
    const cursor = ENDS_IN_WORD.test(before) ? splitWords(before).length : -1

    const seen: typeof this.seen = new Map()
    const done: Change[] = []
    let [i, j] = [0, 0]
    for (const [nextI, nextJ] of [...pairs, [this.words.length, words.length] as const]) {
      const [start, end] = this.within([i, nextI], words, [j, nextJ])
      const change = i >= this.from && nextI <= this.to && this.changeOf([i, nextI], words, [start, end], text)
      if (change) {
        const key = `${change.heard}|${change.written}`
        const before = this.seen.get(key)
        seen.set(key, { change, since: before?.since ?? now, again: before !== undefined })
        // They may still be writing the word that the cursor is behind.
        if (end !== cursor && now - (before?.since ?? now) >= DONE_AFTER_MS) done.push(...this.tell(key, change))
      }
      ;[i, j] = [nextI + 1, nextJ + 1]
    }
    this.seen = seen
    return done
  }

  /** What was changed before the text was sent, or before it was time to stop looking. */
  left(): Change[] {
    // What was only there once may be half a word.
    return [...this.seen].flatMap(([key, { change, again }]) => (again ? this.tell(key, change) : []))
  }

  private tell(key: string, change: Change): Change[] {
    if (this.told.has(key)) return []
    this.told.add(key)
    return [change]
  }

  /** Without what someone wrote in front of the text or behind it, which is right next to its first and last words. */
  private within([i, endI]: [number, number], words: string[], [j, endJ]: [number, number]): [number, number] {
    let [start, end] = [j, endJ]
    if (endI === this.to && endI > i) {
      const sentence = words.slice(j, endJ).findIndex(endsSentence)
      end = Math.min(endJ, j + endI - i, sentence < 0 ? endJ : j + sentence + 1)
    }
    if (i === this.from && endI > i)
      start = Math.max(j, end - (endI - i), words.slice(0, Math.max(j, end - 1)).findLastIndex(endsSentence) + 1)
    return [start, end]
  }

  private changeOf(
    [i, endI]: [number, number],
    words: string[],
    [j, endJ]: [number, number],
    [from, to]: readonly [number, number],
  ): Change | null {
    if (endI - i > CHANGED_WORDS_MAX || endJ - j > CHANGED_WORDS_MAX) return null
    const heard = bare(joined(this.words.slice(i, endI)))
    const written = bare(joined(words.slice(j, endJ)))
    if (!heard || !written) return null
    if (Math.max(heard.length, written.length) > WORD_MAX_LENGTH) return null
    // Nothing that was in the field already.
    let start = j
    while (start > Math.max(from, j - SENTENCE_WORDS_MAX) && !endsSentence(words[start - 1]!)) start--
    let end = endJ
    while (end < Math.min(to, endJ + SENTENCE_WORDS_MAX) && !endsSentence(words[end - 1]!)) end++
    return { heard, written, sentence: joined(words.slice(start, end)).slice(0, CORRECTED_SENTENCE_MAX) }
  }
}
