import { WORD_MAX_LENGTH, WORDS_MAX } from "@sooth/protocol/models"

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** What to add to `words` for what was typed, on lines or with commas, or why that can't be. */
export function readWords(typed: string, words: string[]): { add: string[] } | { problem: string } {
  const add = typed
    .split(/[\n,]/)
    .map((word) => word.trim())
    .filter(Boolean)
  const tooLong = add.find((word) => word.length > WORD_MAX_LENGTH)
  if (tooLong) {
    return { problem: `“${tooLong.slice(0, 20)}…” is longer than ${WORD_MAX_LENGTH} characters. Shorten it.` }
  }
  const isNew = add.filter(
    (word, i) => !words.some((other) => same(word, other)) && add.findIndex((other) => same(word, other)) === i,
  )
  const excess = words.length + isNew.length - WORDS_MAX
  if (excess > 0) return { problem: `There’s room for ${WORDS_MAX} words, and this is ${excess} too many.` }
  return { add }
}
