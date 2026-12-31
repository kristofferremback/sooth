import { OVERRIDE } from "../shared"

/** What macOS calls the list of those that may type and see keys. It has had another name twice in macOS 27. */
export function typingListOf(macVersion: string): string {
  const [major = 0, minor = 0] = macVersion.split(".").map(Number)
  if (major > 27 || (major === 27 && minor >= 3)) return OVERRIDE
  return major === 27 ? "Device Control and Data Access" : "Accessibility"
}
