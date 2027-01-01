import { isRightToLeft, joinPieces, splitWords } from "@sooth/protocol/writing"
import { expect, test } from "bun:test"
import { lineUp } from "../src/said"

test.each([
  ["Hello, there. You", 3],
  ["안녕하세요 반갑습니다", 2],
  ["مرحبا كيف حالك", 3],
  ["我们明天去北京。", 4],
  ["明日 Threa で「会議」をします。", 7],
  ["พรุ่งนี้เราจะไปกรุงเทพ", 5],
])("should split %j into words without losing any of it", (text, count) => {
  const words = splitWords(text)
  expect(words.join("")).toBe(text)
  // How many exactly is up to the dictionary.
  expect(Math.abs(words.length - count)).toBeLessThanOrEqual(1)
})

test("should keep a bracket with the word that it is around", () => {
  expect(splitWords("これは「会議」です。")).toContain("「会議」")
})

test("should join pieces with a space only where the language has one", () => {
  expect(joinPieces(["so", "", "hello", "there"])).toBe("so hello there")
  expect(joinPieces(["明日は", "会議です。", "Threa", "で"])).toBe("明日は会議です。Threaで")
})

test("should cross out only what was left out of a sentence without spaces", () => {
  const left = lineUp("えっと明日会議をします", "明日会議をします。").filter(({ written }) => !written)
  expect(left.map(({ said }) => said).join("")).toBe("えっと")
})

test("should go the way of the first letter", () => {
  expect(["مرحبا Bo", "2. שלום", "Hello مرحبا", "123", ""].map(isRightToLeft)).toEqual([
    true,
    true,
    false,
    false,
    false,
  ])
})
