import { expect, test } from "bun:test"
import type { Words } from "../src/shared"
import { lineWords, takePlaces } from "../src/stone/line-words"

test("should show what is tidied up as it would be typed, and the rest as it was heard", () => {
  const settled = "so um hello\nthere now"
  const tidied = { text: "Hello\nthere.", covers: "so um hello\nthere".length }
  expect(lineWords({ settled, partial: "what comes", tidied })).toEqual([
    { text: "Hello", settled: true, above: true, spaced: true },
    { text: "there.", settled: true, above: true, spaced: true },
    { text: "now", settled: true, above: false, spaced: true },
    { text: "what", settled: false, above: false, spaced: true },
    { text: "comes", settled: false, above: false, spaced: true },
  ])
})

test("should have only the last words of a long take", () => {
  const all = Array.from({ length: 200 }, (_, i) => `w${i}`)
  const words = lineWords({ settled: all.slice(0, 150).join(" "), partial: all.slice(150).join(" "), tidied: null })
  expect(words.map(({ text }) => text)).toEqual(all.slice(140))
})

test.each([
  ["a guess that goes on", "what come", "what comes next", [0, 1, null]],
  ["a guess that was wrong", "sorry", "so I", [0, null]],
  ["words that are left out", "so um I uh think", "I think", [2, 4]],
  ["another way to write them", "hello there you", "Hello, there. You", [0, 1, 2]],
  ["a number for a word", "two milk and one tea", "2 milk and 1 tea", [0, 1, 2, 3, 4]],
  ["more words than before", "call bob", "please call Bob", [null, 0, 1]],
  ["older ones that are gone", "a b c d", "c d e", [2, 3, null]],
  ["a changed one at the start", "um gonna go", "will go", [1, 2]],
  ["nothing yet", "", "hello", [null]],
])("should give words the places of those that were there: %s", (_, shown, next, places) => {
  expect(takePlaces(shown.split(" ").filter(Boolean), next.split(" "))).toEqual(places)
})

test("should have a space between words only where their language has one", () => {
  const line = (words: Partial<Words>) =>
    lineWords({ settled: "", partial: "", tidied: null, ...words }).map(({ text, spaced }) =>
      spaced ? `${text}_` : text,
    )
  expect(line({ settled: "明日 Threa で", partial: "会議を" }).join("")).toBe("明日_Threa_で会議を")
  expect(line({ settled: "明日。" }).length).toBe(1)
  expect(line({ settled: "send it", partial: "to Bo" }).join("")).toBe("send_it_to_Bo_")
})
