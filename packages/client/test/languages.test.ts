import { describeLanguages, findLanguage } from "@sooth/protocol/languages"
import { suggestLanguages } from "@sooth/client/listens"
import { DEFAULT_SETTINGS } from "@sooth/protocol"
import { expect, test } from "bun:test"

test("should find a language by how its name begins", () => {
  const found = ["swed", " Mandarin", "chi", "s", "maori", "klingon", ""].map(findLanguage)
  expect(found).toEqual([
    "Swedish",
    "Chinese (Mandarin)",
    "Chinese (Mandarin)",
    expect.any(String),
    "Māori",
    null,
    null,
  ])
  expect(describeLanguages("assemblyai/stt-3.7-realtime", "Thai")).toBe("Doesn’t understand Thai")
  expect(describeLanguages("soniox/stt-rt-v6", "Thai")).toBe("Understands Thai")
  expect(describeLanguages("soniox/stt-rt-v6", null)).toBe("63 languages")
})

test("should suggest the languages that someone may be typing, without their own", () => {
  const settings = { ...DEFAULT_SETTINGS, languages: ["sv"] }
  const names = (typed: string) => suggestLanguages(typed, settings).suggestions.map(({ name }) => name)
  expect(names("s")).toHaveLength(5)
  expect(names("sw")).toEqual(["Swahili"])
  // By any word of its name, after those that begin with it.
  expect(names("man")).toEqual(["Chinese (Mandarin)"])
  expect(names(" ")).toEqual([])
  expect(suggestLanguages(" ", settings).problem).toBe(null)
  expect(suggestLanguages("swed", settings).problem).toBe("Swedish is there already.")
  expect(suggestLanguages("klingon", settings).problem).toBe("None of them lists that language.")
})
