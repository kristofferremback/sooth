import ApplicationServices

/**
 * Whether macOS lets Sooth see keys and press them in every app. From 27.3 on, Accessibility can be allowed for some apps
 * only, and says yes for those while no key gets through.
 */
func mayType() -> Bool {
  if #available(macOS 27.3, *) { return CGPreflightPostEventAccess() }
  return AXIsProcessTrusted()
}

/** Puts Sooth where someone can allow it. */
func askToType() {
  if #available(macOS 27.3, *) {
    // Nothing asks them any more, but Sooth is among those that asked recently.
    CGRequestPostEventAccess()
  } else {
    AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue(): true] as CFDictionary)
  }
}
