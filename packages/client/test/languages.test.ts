import { describeLanguages, findLanguage } from "@sooth/protocol/languages"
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
