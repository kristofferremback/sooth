import { green, red } from "./terminal"

export interface DiffPart {
  type: "same" | "removed" | "added"
  text: string
}

/** Word by word, from a longest common subsequence. */
export function diffWords(before: string, after: string): DiffPart[] {
  const a = before.split(/\s+/).filter(Boolean)
  const b = after.split(/\s+/).filter(Boolean)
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
  const parts: DiffPart[] = []
  const add = (type: DiffPart["type"], word: string) => {
    const last = parts.at(-1)
    if (last?.type === type) last.text += ` ${word}`
    else parts.push({ type, text: word })
  }
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      add("same", a[i++]!)
      j++
    } else if (j === b.length || (i < a.length && common[(i + 1) * width + j]! >= common[i * width + j + 1]!)) {
      add("removed", a[i++]!)
    } else {
      add("added", b[j++]!)
    }
  }
  return parts
}

export function formatDiff(parts: DiffPart[]): string {
  return parts
    .map(({ type, text }) => {
      if (type === "same") return text
      return type === "removed" ? red(`[-${text}-]`) : green(`{+${text}+}`)
    })
    .join(" ")
}
