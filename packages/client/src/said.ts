import { splitWords } from "@sooth/protocol/writing"
import { matchWords } from "./diff"

/** A stretch that is in both, or only in what was said (`written` is empty), or only in what was written. */
export interface Segment {
  said: string
  written: string
}

/** Lines up a transcript with what was made of it, where "get user by ID" and "getUserById" are the same words. */
export function lineUp(raw: string, text: string): Segment[] {
  const said = splitWords(raw)
  const written = splitWords(text)
  const a = pieces(said)
  const b = pieces(written)
  const segments: Segment[] = []
  let nextSaid = 0
  let nextWritten = 0
  const take = (toSaid: number, toWritten: number): Segment => {
    const segment = {
      said: said.slice(nextSaid, toSaid).join(""),
      written: written.slice(nextWritten, toWritten).join(""),
    }
    nextSaid = Math.max(nextSaid, toSaid)
    nextWritten = Math.max(nextWritten, toWritten)
    return segment
  }
  const addUnmatched = (toSaid: number, toWritten: number) => {
    const { said, written } = take(toSaid, toWritten)
    if (said) segments.push({ said, written: "" })
    if (written) segments.push({ said: "", written })
  }
  const matches = matchWords(
    a.map(({ key }) => key),
    b.map(({ key }) => key),
  )
  for (const [i, j] of matches) {
    const atSaid = a[i]!.word
    const atWritten = b[j]!.word
    // A word that is already in a segment pulls its other half into the same one.
    if (atSaid >= nextSaid && atWritten >= nextWritten) addUnmatched(atSaid, atWritten)
    const match = take(atSaid + 1, atWritten + 1)
    const last = segments.at(-1)
    if (last?.said && last.written) {
      last.said += match.said
      last.written += match.written
    } else {
      segments.push(match)
    }
  }
  addUnmatched(said.length, written.length)
  return segments
}

const PIECE = /\p{Lu}+(?!\p{Ll})|\p{Lu}?[\p{Ll}\p{Lo}\p{M}\p{N}'’]+|\p{L}/gu

/** What each word is made of, split at punctuation and capitals. */
function pieces(words: string[]): { key: string; word: number }[] {
  return words.flatMap((text, word) =>
    (text.match(PIECE) ?? []).map((piece) => ({ key: piece.toLowerCase().replaceAll("’", "'"), word })),
  )
}
