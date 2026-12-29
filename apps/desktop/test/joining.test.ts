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
])("should put a space between %j and %j only where one belongs", (before, text, expected) => {
  expect(joinTo(before, text)).toBe(expected)
})
