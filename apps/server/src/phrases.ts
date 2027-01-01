import { isSamePhrase, markOf, PASTE_HERE, replaceMarks, type Mishearing } from "@sooth/protocol"
import { UNSPACED } from "@sooth/protocol/writing"

/** Said to have what was copied put there: in English, the Nordic languages, German, Dutch, French, Spanish, and so on. */
const PASTING =
  /past(e|ing)|clipboard|insert|klistra|infoga|urklipp|lim inn|sett inn|indsæt|sæt ind|füg|zwischenablage|plak|coll(e|er|ez)\b|pega|incolla|\bcol(a|e|ar)\b|liitä|wklej/iu

/**
 * Those that may be in a transcript, as it was heard. A model that is told about the others too gets worse at everything
 * else that it should do.
 */
export function findPossible(transcript: string, phrases: readonly string[]): string[] {
  const heard = transcript.toLowerCase()
  const said = new Set(wordsOf(heard))
  return phrases.filter((phrase) => {
    if (phrase === PASTE_HERE) return PASTING.test(transcript)
    const words = wordsOf(phrase)
    // Not every language has spaces between its words.
    if (heard.includes(phrase.toLowerCase())) return true
    return words.filter((word) => said.has(word)).length >= words.length / 2
  })
}

const SPACED = `(?:(?![${UNSPACED}])[\\p{L}\\p{N}])`

const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []

/** Those whose words are in a transcript again. A model isn't told about the others either. */
export function findMisheard(transcript: string, mishearings: readonly Mishearing[]): Mishearing[] {
  return mishearings.filter(({ heard }) => saying([heard]).test(transcript))
}

/** Finds any of them as whole words. Without spaces between them, nothing tells where a word ends. */
function saying(phrases: readonly string[]): RegExp {
  const any = phrases.map((phrase) => phrase.split(/\s+/).map(RegExp.escape).join("\\s+")).join("|")
  return new RegExp(`(?<!${SPACED})(?:${any})(?!${SPACED})`, "giu")
}

/** Marks the phrases in a transcript that no model tidied up, where every one that was said counts. */
export function markPhrases(transcript: string, phrases: readonly string[]): string {
  if (!phrases.length) return transcript
  // The longest first, as "my work address" can also have "work address" in it.
  const said = saying(phrases.toSorted((a, b) => b.length - a.length))
  return separatePasted(transcript.replace(said, (words) => markFor(words, phrases) ?? words))
}

/** The mark for a transcript that is a phrase and nothing else. */
export function markAlone(transcript: string, phrases: readonly string[]): string | null {
  return markFor(transcript.replace(/[.,!?…。、！？\s]+$/, ""), phrases)
}

/** Corrects the marks that a model wrote, and leaves only the words of those that it made up. */
export function tidyMarks(text: string, phrases: readonly string[]): string {
  return separatePasted(replaceMarks(text, (words) => markFor(words, phrases) ?? words))
}

function markFor(words: string, phrases: readonly string[]): string | null {
  const said = words.trim().replace(/\s+/g, " ")
  const phrase = phrases.find((phrase) => isSamePhrase(phrase, said))
  return phrase ? markOf(phrase) : null
}

/** With the space on both sides. The period after a list's number doesn't end a sentence. */
const BETWEEN_SENTENCES = new RegExp(
  `(^|(?<!^\\s*\\d+)[.!?…]["'”’)]*|:(?=\\s*${markOf(PASTE_HERE)}\\.?\\s*\\p{Lu}))(\\s*)${markOf(PASTE_HERE)}\\.?(\\s*)(?=(\\p{Lu})|$(?!\\n))`,
  "gmu",
)

/** What was copied can be long, so between sentences it gets a line of its own. Models forget that. */
function separatePasted(text: string): string {
  const lineBreak = (space: string) => (space.includes("\n") ? space : "\n")
  return text.replace(
    BETWEEN_SENTENCES,
    (_, end: string, before: string, after: string, next?: string) =>
      (end && end + lineBreak(before)) + markOf(PASTE_HERE) + (next ? lineBreak(after) : after),
  )
}
