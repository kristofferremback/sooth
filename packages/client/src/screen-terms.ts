import { CONTEXT_TERMS_MAX } from "@sooth/protocol"

// What counts as a term is shown by packages/protocol/test/screen-terms.json, which every app's tests read.

const TERM_LENGTH_MAX = 80
const TOKEN = /[\p{L}\p{N}_@.\-]+(\(\))?/gu
const URL_OR_EMAIL = /\b\w+:\/\/\S+|[\w.+-]+@[\w-]+(\.[\w-]+)+/g
const whole = (...patterns: RegExp[]) => patterns.map(({ source }) => new RegExp(`^(?:${source})$`, "u"))
const IDENTIFIERS = whole(
  // Handles.
  /@\w[\w.\-]+/u,
  // camelCase and PascalCase.
  /[\p{L}\p{N}]*\p{Ll}\p{Lu}[\p{L}\p{N}]*/u,
  // snake_case.
  /_*[\p{L}\p{N}]+(_+[\p{L}\p{N}]+)+_*/u,
  // Dotted names.
  /\.?[\p{L}_][\p{L}\p{N}_\-]+(\.[\p{L}_][\p{L}\p{N}_\-]+)+/u,
  // Dotfiles.
  /\.\p{Ll}[\p{L}\p{N}_\-]+/u,
)
const [KEBAB, FILE, CALL] = whole(
  /[\p{L}\p{N}]+([.\-]+[\p{L}\p{N}]+)*-[\p{L}\p{N}]+([.\-]+[\p{L}\p{N}]+)*/u,
  /[\p{L}\p{N}_\-]{2,}(\.[\p{L}\p{N}_\-]+)*\.\p{L}[\p{L}\p{N}]{0,4}/u,
  /[\p{L}_][\p{L}\p{N}_.]*\(\)/u,
) as [RegExp, RegExp, RegExp]
/** One to three capitalised words after a word or a comma: `ask Anna Karlsson`. */
const NAME =
  /(?<=[\p{Ll}\p{N}],?\x20)\p{Lu}[\p{L}\p{N}'’\-]+(\x20\p{Lu}[\p{L}\p{N}'’\-]+){0,2}(?![\p{L}\p{N}_@(]|\.\p{L})/gu

/** Names and identifiers in what is on the screen, in the order they come. Everything else stays behind. */
export function findTerms(texts: Iterable<string>): string[] {
  const terms = new Set<string>()
  for (const text of texts) {
    for (const term of termsIn(text)) {
      terms.add(term)
      if (terms.size === CONTEXT_TERMS_MAX) return [...terms]
    }
  }
  return [...terms]
}

function termsIn(text: string): string[] {
  const clean = text.replace(URL_OR_EMAIL, " ")
  const found: { at: number; term: string }[] = []
  for (const match of clean.matchAll(TOKEN)) {
    const term = identifier(match[0])
    if (term) found.push({ at: match.index, term })
  }
  for (const match of clean.matchAll(NAME)) {
    if (isMidSentence(clean, match.index)) found.push({ at: match.index, term: match[0].replace(/['’-]+$/, "") })
  }
  return found
    .sort((a, b) => a.at - b.at)
    .map(({ term }) => term)
    .filter((term) => term.length <= TERM_LENGTH_MAX)
}

function identifier(token: string): string | null {
  const word = token.replace(/[.-]+$/, "").replace(/^-+/, "")
  if (CALL.test(word)) return word.slice(0, -2)
  const hasLetter = /\p{L}/u.test(word)
  const isIdentifier =
    IDENTIFIERS.some((pattern) => pattern.test(word)) ||
    (hasLetter && ((KEBAB.test(word) && /\p{N}/u.test(word)) || FILE.test(word)))
  return isIdentifier ? word : null
}

/** `New Message Settings` is a heading, where capitals say nothing. */
function isMidSentence(text: string, at: number): boolean {
  const before = text.slice(0, at - 1)
  return before.endsWith(",") || /^[\p{Ll}\p{N}]/u.test(before.slice(before.lastIndexOf(" ") + 1))
}
