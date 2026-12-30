/** What someone says, and the text that takes its place. Only their own devices know the text. */
export interface Snippet {
  phrase: string
  text: string
}

export const SNIPPETS_MAX = 100
export const PHRASE_MAX_LENGTH = 50
export const SNIPPET_MAX_LENGTH = 4_000

/** The phrase for whatever was copied last, on a device that may paste it. */
export const PASTE_HERE = "paste here"

/** Two phrases that sound the same are the same. */
export const isSamePhrase = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** What the server writes in a text for a phrase, because it doesn't know what goes there. */
export const markOf = (phrase: string) => `⟦${phrase}⟧`

// Also a bracket without another one, so that taking away a mark can't make one of what is around it.
const MARK = /⟦([^⟦⟧]*)⟧|[⟦⟧]/g

export function replaceMarks(text: string, textFor: (phrase: string) => string): string {
  return text.replace(MARK, (_, phrase?: string) => (phrase === undefined ? "" : textFor(phrase)))
}
