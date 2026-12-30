import { expect, test } from "bun:test"
import { fillIn, readSnippet } from "../src"

const snippets = [
  { phrase: "my address", text: "Storgatan 1\n$& ⟦paste here⟧" },
  { phrase: "my email", text: "anna@example.com" },
]

test("should put the texts where their marks are, and leave the phrase of one that is gone", () => {
  const text = "To ⟦My address⟧: ⟦paste here⟧, from ⟦my phone number⟧."
  expect(fillIn(text, snippets)).toBe("To Storgatan 1\n$& ⟦paste here⟧: [paste], from my phone number.")
})

test("should read a new snippet as it will be heard, and say what is wrong with one that can't be", () => {
  const read = (phrase: string, text = "x", old?: string) =>
    readSnippet({ phrase, text }, snippets, old === undefined ? undefined : { phrase: old, text: "" })
  expect(read("  my   phone . ", " 070\n")).toEqual({ snippet: { phrase: "my phone", text: "070" } })
  expect(read("My Email", "bo@example.com", "my email")).toHaveProperty("snippet")
  for (const phrase of ["", " .", "MY EMAIL", "Paste here", "a".repeat(51)]) {
    expect(read(phrase)).toHaveProperty("field", "phrase")
  }
  expect(read("my email", "x", "my address")).toHaveProperty("field", "phrase")
  for (const text of [" ", "a".repeat(4_001)]) expect(read("my phone", text)).toHaveProperty("field", "text")
})
