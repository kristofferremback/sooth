import { expect, test } from "bun:test"
import { typingListOf } from "../src/main/typing-list"

test.each([
  ["15.7.2", "Accessibility"],
  ["26.4", "Accessibility"],
  ["27.0", "Device Control and Data Access"],
  ["27.2.1", "Device Control and Data Access"],
  ["27.3", "System & App Protection Override"],
  ["28.0", "System & App Protection Override"],
])("should name the list of macOS %s", (version, name) => {
  expect(typingListOf(version)).toBe(name)
})
