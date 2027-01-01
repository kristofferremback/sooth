import { expect, test } from "bun:test"
import { joinTo } from "../src/main/joining"

test.each([
  ["", "Hello", "Hello"],
  ["So", "hello", " hello"],
  ["So ", "hello", "hello"],
  ["So\n", "hello", "hello"],
  ["Done.", "Next", " Next"],
  ["(", "hello", "hello"],
  ["So", ", then", ", then"],
  ["So", "(perhaps)", " (perhaps)"],
  ["Så", "här", " här"],
  ["Call", "+46 70", " +46 70"],
  ["今日は。", "元気です", "元気です"],
  ["Threa", "で話す", "で話す"],
  ["مرحبا", "كيف الحال", " كيف الحال"],
  ["مرحبا", "؟", "؟"],
])("should put a space between %j and %j only where one belongs", (before, text, expected) => {
  expect(joinTo({ before, selected: "" }, text)).toBe(expected)
})

test.each([
  ["a ", "word ", "text "],
  ["a", "\nsome words\n", "\ntext\n"],
  ["**", "word", "text"],
  ["a", " word", " text"],
  ["a ", "  ", "text"],
])("should keep the space that was selected along with some words: %j, %j", (before, selected, expected) => {
  expect(joinTo({ before, selected }, "text")).toBe(expected)
})
