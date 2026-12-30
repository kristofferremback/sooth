import {
  isSamePhrase,
  markOf,
  PASTE_HERE,
  PHRASE_MAX_LENGTH,
  replaceMarks,
  SNIPPET_MAX_LENGTH,
  SNIPPETS_MAX,
  type Snippet,
} from "@sooth/protocol/snippets"

/** A text as someone reads it. Nobody keeps what was pasted into it, and of a snippet that is gone the phrase is left. */
export function fillIn(text: string, snippets: readonly Snippet[], copied = "[paste]"): string {
  return replaceMarks(text, (phrase) => {
    if (phrase === PASTE_HERE) return copied
    return snippets.find((snippet) => isSamePhrase(snippet.phrase, phrase))?.text ?? phrase
  })
}

export const hasPasteMark = (text: string) => text.includes(markOf(PASTE_HERE))

/** What the server listens for. It never gets the texts. */
export function phrasesOf(snippets: readonly Snippet[], mayPaste: boolean): string[] {
  return [...snippets.map(({ phrase }) => phrase), ...(mayPaste ? [PASTE_HERE] : [])]
}

/** As it will be heard. */
export const asPhrase = (typed: string) =>
  typed
    .replace(/\s+/g, " ")
    .replace(/[\s.,!?…]+$/, "")
    .trimStart()

/** What was typed for a new snippet, or in place of `old`, or why that can't be one. */
export function readSnippet(
  typed: Snippet,
  snippets: readonly Snippet[],
  old?: Snippet,
): { snippet: Snippet } | { problem: string; field: keyof Snippet } {
  const phrase = asPhrase(typed.phrase)
  const text = typed.text.trim()
  const inPhrase = (problem: string) => ({ problem, field: "phrase" as const })
  if (!phrase) return inPhrase("Write what you’ll say.")
  if (phrase.length > PHRASE_MAX_LENGTH) return inPhrase(`Make it ${PHRASE_MAX_LENGTH} characters or shorter.`)
  if (/[⟦⟧]/.test(phrase)) return inPhrase("Use only what you can say.")
  if (isSamePhrase(phrase, PASTE_HERE)) return inPhrase("“Paste here” already pastes what you’ve copied.")
  const others = snippets.filter((other) => !old || !isSamePhrase(other.phrase, old.phrase))
  if (others.some((other) => isSamePhrase(other.phrase, phrase))) return inPhrase("You already have a text for that.")
  if (others.length >= SNIPPETS_MAX) return inPhrase(`There’s room for ${SNIPPETS_MAX}. Remove one first.`)
  if (!text) return { problem: "Write the text it stands for.", field: "text" }
  if (text.length > SNIPPET_MAX_LENGTH) {
    return { problem: `The text can have ${SNIPPET_MAX_LENGTH} characters. This has ${text.length}.`, field: "text" }
  }
  return { snippet: { phrase, text } }
}
