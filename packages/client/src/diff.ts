import { splitWords } from "@sooth/protocol/writing"

export interface DiffPart {
  type: "same" | "removed" | "added"
  text: string
}

/** The longest common subsequence, as pairs of indexes into `a` and `b`. */
export function matchWords(a: string[], b: string[]): [number, number][] {
  // common[i * width + j] is how many words a[i..] and b[j..] share. An hour of speech is about 10,000 words.
  const width = b.length + 1
  const common = new Uint16Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i * width + j] =
        a[i] === b[j]
          ? common[(i + 1) * width + j + 1]! + 1
          : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!)
    }
  }
  const pairs: [number, number][] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) pairs.push([i++, j++])
    else if (common[(i + 1) * width + j]! >= common[i * width + j + 1]!) i++
    else j++
  }
  return pairs
}

/** Word by word. */
export function diffWords(before: string, after: string): DiffPart[] {
  const a = splitWords(before)
  const b = splitWords(after)
  const parts: DiffPart[] = []
  const add = (type: DiffPart["type"], words: string[]) => {
    if (!words.length) return
    const last = parts.at(-1)
    if (last?.type === type) last.text += words.join("")
    else parts.push({ type, text: words.join("") })
  }
  let i = 0
  let j = 0
  for (const [nextI, nextJ] of [...matchWords(a.map(trim), b.map(trim)), [a.length, b.length] as const]) {
    add("removed", a.slice(i, nextI))
    add("added", b.slice(j, nextJ))
    add("same", a.slice(nextI, nextI + 1))
    i = nextI + 1
    j = nextJ + 1
  }
  return parts.map(({ type, text }) => ({ type, text: text.trim().replace(/\s+/g, " ") }))
}

const trim = (word: string) => word.trim()
