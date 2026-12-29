import type { OpenedRecording } from "@sooth/protocol"
import type { TakePagesState } from "./take-pages"

export interface Found {
  voice: "written" | "said"
  text: string
  at: number
}

/** Where `query` is in what was written, or else in what was said. */
export function findInRecording(
  { text, raw }: Pick<OpenedRecording, "text" | "raw">,
  query: string,
): Found | null {
  const needle = query.toLowerCase()
  for (const [voice, candidate] of [["written", text], ["said", raw]] as const) {
    const at = candidate.toLowerCase().indexOf(needle)
    if (at >= 0) return { voice, text: candidate, at }
  }
  return null
}

/** `length` characters from what was found on, with enough before it to see what it is part of. */
export function excerpt({ text, at }: Found, query: string, length: number) {
  const start = at > 60 ? text.lastIndexOf(" ", at - 30) + 1 : 0
  const end = at + query.length
  return {
    before: (start > 0 ? "… " : "") + text.slice(start, at),
    match: text.slice(at, end),
    after: text.slice(end, end + length),
  }
}

/** How a search through the takes goes, which are fetched while it does. */
export function describeSearch(found: number, searched: number, status: TakePagesState["status"]): string {
  const takes = (n: number) => `${n} ${n === 1 ? "take" : "takes"}`
  if (status === "failed") return `${takes(found)} found in the ${searched} searched so far.`
  if (status !== "all") return `${takes(found)} found. Still searching, ${searched} so far.`
  return found ? `${takes(found)} found` : "Nothing found. Try fewer or other words."
}
