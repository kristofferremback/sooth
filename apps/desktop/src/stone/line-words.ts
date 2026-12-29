import type { Words } from "../shared"

/** More than fit on any line. */
const MOST = 60

/** A word on the line. `index` counts from the start of the take, so that a corrected guess keeps its place. */
export interface LineWord {
  index: number
  text: string
  settled: boolean
  tidied: boolean
}

/** The last words heard, one by one. Those that the tidied text already stands for are marked. */
export function lineWords({ settled, partial, tidied }: Words): LineWord[] {
  const covers = tidied?.covers ?? settled.length
  return [...`${settled} ${partial}`.matchAll(/\S+/g)]
    .map(({ 0: text, index: from }, index) => {
      const to = from + text.length
      return { index, text, settled: to <= settled.length, tidied: to <= covers }
    })
    .slice(-MOST)
}
