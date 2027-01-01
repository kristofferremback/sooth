// How languages put words next to each other. The Android app has the same in Writing.kt.

/** Chinese, Japanese, Thai, Lao, Khmer and Burmese have no spaces between words. For inside [] in a pattern. */
export const UNSPACED =
  "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}ー"
/** Their punctuation, which has its own space in it. */
const WIDE = "\u3001-\u3003\u3008-\u3011\u3014-\u301b・\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65"

const HAS_UNSPACED = new RegExp(`[${UNSPACED}]`, "u")
const ENDS_UNSPACED = new RegExp(`[${UNSPACED}${WIDE}]\\p{M}*$`, "u")
const STARTS_UNSPACED = new RegExp(`^[${UNSPACED}${WIDE}]`, "u")
const FIRST_LETTER = /\p{L}/u
const RIGHT_TO_LEFT = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u

/** Whether no space belongs between them, whatever else they are. */
export const areUnspaced = (text: string, next: string) => ENDS_UNSPACED.test(text) || STARTS_UNSPACED.test(next)

/** Pieces of what someone said, as one text. */
export const joinPieces = (texts: readonly string[]) =>
  texts.reduce((all, next) => (all && next && !areUnspaced(all.slice(-4), next) ? `${all} ${next}` : all + next), "")

/** By its first letter, as browsers and phones do. */
export const isRightToLeft = (text: string) => RIGHT_TO_LEFT.test(FIRST_LETTER.exec(text)?.[0] ?? "")

let splitter: Intl.Segmenter | undefined

/** Each with the punctuation and the space behind it, so that together they are the text, without space in front. */
export function splitWords(text: string): string[] {
  return (text.match(/\S+\s*/g) ?? []).flatMap((word) => (HAS_UNSPACED.test(word) ? splitUnspaced(word) : [word]))
}

function splitUnspaced(text: string): string[] {
  splitter ??= new Intl.Segmenter(undefined, { granularity: "word" })
  const words: string[] = []
  for (const { segment } of splitter.segment(text)) {
    const last = words.length - 1
    // What opens goes with the word behind it, and the rest of the punctuation with the one before.
    const starts = /[\p{L}\p{N}\p{Ps}\p{Pi}]/u.test(segment)
    if (last >= 0 && (!starts || !/[\p{L}\p{N}]/u.test(words[last]!))) words[last] += segment
    else words.push(segment)
  }
  return words
}
