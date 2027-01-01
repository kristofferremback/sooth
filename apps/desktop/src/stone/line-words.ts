import { matchWords } from "@sooth/client/diff"
import { areUnspaced, splitWords } from "@sooth/protocol/writing"
import type { Words } from "../shared"

/** More than fit on any line. */
const MOST = 60
/** Of each text, as a take can be an hour long. */
const MOST_LENGTH = 2_000

export interface LineWord {
  text: string
  settled: boolean
  /** In the text above the line. */
  above: boolean
  /** There is a space behind it. */
  spaced: boolean
}

/** The last words of the take: as they would be typed, and after those the ones that nobody tidied up yet. */
export function lineWords({ settled, partial, tidied }: Words): LineWord[] {
  const words = (text: string, settled: boolean, above: boolean) =>
    splitWords(text.slice(-MOST_LENGTH)).map((word, i, all) => ({
      text: word.trimEnd(),
      settled,
      above,
      spaced: /\s$/.test(word) || (i === all.length - 1 && !areUnspaced(word, "")),
    }))
  return [
    ...words(tidied?.text ?? settled, true, true),
    ...words(tidied ? settled.slice(tidied.covers) : "", true, false),
    ...words(partial, false, false),
  ].slice(-MOST)
}

/**
 * For each of the `next` words the index of the one in `shown` whose place it takes, or null for a new one. The others
 * leave. A word that was heard or written in another way takes the place of the one before it.
 */
export function takePlaces(shown: string[], next: string[]): (number | null)[] {
  const places: (number | null)[] = next.map(() => null)
  const matches = matchWords(shown.map(bare), next.map(bare))
  let from = 0
  let to = 0
  for (const [i, j] of [...matches, [shown.length, next.length] as const]) {
    // What is before the first match has glided out at the start, so there the last ones belong together.
    const late = to === 0 && matches.length ? i - from - (j - to) : 0
    for (let at = to; at < j; at++) {
      const place = from + at - to + late
      if (place >= from && place < i) places[at] = place
    }
    if (j < next.length) places[j] = i
    from = i + 1
    to = j + 1
  }
  return places
}

/** Without what tidying up changes in a word that stays. */
const bare = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "") || word
