import AppKit

/** What cannot take any text, whatever is pasted. Anything else might, also when it doesn't say so. */
private let NO_FIELDS: Set<String> = [
  kAXButtonRole, kAXCheckBoxRole, kAXRadioButtonRole, kAXPopUpButtonRole, kAXMenuButtonRole, kAXImageRole,
  kAXStaticTextRole, kAXSliderRole, "AXLink", "AXHeading", "AXWebArea",
]
/** Around the cursor. */
private let TEXT_MAX = 2_000
/** Enough to see that it is more than Sooth sends along. */
private let SELECTED_MAX = 4_001
/** In all, from the rest of the window. */
private let TEXTS_MAX = 20_000

/** Reads the app in front, as far as it lets others. All of it is gone once it has been answered. */
struct Reader {
  /** Slow apps answer slowly, and nothing else should wait for that. */
  static let queue = DispatchQueue(label: "reader", qos: .userInitiated)

  private let app: NSRunningApplication?
  private let deadline: Date
  private let element: AXUIElement?

  init(_ app: NSRunningApplication?, _ deadline: Date) {
    self.app = app
    self.deadline = deadline
    element = app.map { AXUIElementCreateApplication($0.processIdentifier) }
  }

  func read(_ withTexts: Bool) -> [String: Any] {
    var screen: [String: Any] = ["app": app?.localizedName ?? ""]
    guard let element else { return screen }
    if withTexts {
      // Chrome says nothing about its pages before someone asks what it is, nor do Electron's apps before they are told
      // to. Their answer comes too late for the names, but in time for what is before the cursor when the text is ready.
      _ = get(element, kAXRoleAttribute)
      AXUIElementSetAttributeValue(element, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    }
    let field = get(element, kAXFocusedUIElementAttribute) as! AXUIElement?
    if let field {
      var subrole: CFTypeRef?
      let error = AXUIElementCopyAttributeValue(field, kAXSubroleAttribute as CFString, &subrole)
      // It may be for a password when it doesn't say.
      guard [.success, .noValue, .attributeUnsupported].contains(error) else { return screen }
      if subrole as? String == kAXSecureTextFieldSubrole { return screen.merging(["secure": true]) { $1 } }
      screen.merge(atCursor(field)) { $1 }
    }
    if withTexts, let window = get(element, kAXFocusedWindowAttribute) as! AXUIElement? { screen["texts"] = texts(window) }
    return screen
  }

  func canType() -> Bool {
    guard let element, let field = get(element, kAXFocusedUIElementAttribute) as! AXUIElement?,
      let role = get(field, kAXRoleAttribute) as? String
    else { return true }
    return !NO_FIELDS.contains(role)
  }

  private func atCursor(_ field: AXUIElement) -> [String: String] {
    guard let value = get(field, kAXSelectedTextRangeAttribute), CFGetTypeID(value) == AXValueGetTypeID() else { return [:] }
    var selected = CFRange()
    AXValueGetValue(value as! AXValue, .cfRange, &selected)
    // Some say that nothing is selected with a place that doesn't exist.
    guard selected.location >= 0, selected.length >= 0, selected.location < NSNotFound / 2 else { return [:] }
    let end = selected.location + selected.length
    let start = max(0, selected.location - TEXT_MAX)
    let length = get(field, kAXNumberOfCharactersAttribute) as? Int ?? end + TEXT_MAX
    let before = text(field, CFRange(location: start, length: selected.location - start))
    let after = text(field, CFRange(location: end, length: max(0, min(TEXT_MAX, length - end))))
    let chosenLength = min(SELECTED_MAX, selected.length)
    let chosen = text(field, CFRange(location: selected.location, length: chosenLength))
    if let before, let after, let chosen {
      return ["before": before, "after": after, "selected": chosen]
    }
    // Some only give all of it.
    guard let all = get(field, kAXValueAttribute) as? NSString, end <= all.length else { return [:] }
    return [
      "before": all.substring(with: NSRange(location: start, length: selected.location - start)),
      "after": all.substring(with: NSRange(location: end, length: min(TEXT_MAX, all.length - end))),
      "selected": all.substring(with: NSRange(location: selected.location, length: chosenLength)),
    ]
  }

  private func text(_ field: AXUIElement, _ range: CFRange) -> String? {
    if range.length == 0 { return "" }
    var range = range
    var text: CFTypeRef?
    let error = AXUIElementCopyParameterizedAttributeValue(
      field, kAXStringForRangeParameterizedAttribute as CFString, AXValueCreate(.cfRange, &range)!, &text)
    return error == .success ? text as? String : nil
  }

  /** Breadth first, so that a window with too much in it is still read from everywhere. */
  private func texts(_ window: AXUIElement) -> [String] {
    var found: [String] = []
    var length = 0
    var level = [window]
    while !level.isEmpty {
      var next: [AXUIElement] = []
      for element in level {
        if Date() > deadline || length > TEXTS_MAX { return found }
        let names = [kAXRoleAttribute, kAXSubroleAttribute, kAXValueAttribute, kAXTitleAttribute, kAXChildrenAttribute]
        var values: CFArray?
        AXUIElementCopyMultipleAttributeValues(element, names as CFArray, [], &values)
        guard let values = values as? [AnyObject], values.count == names.count else { continue }
        if values[1] as? String == kAXSecureTextFieldSubrole { continue }
        // A name is in the first part of a long text as often as in the rest of it.
        for text in [values[2] as? String, values[3] as? String].compactMap({ $0?.prefix(TEXT_MAX) }) where !text.isEmpty {
          found.append(String(text))
          length += text.count
        }
        next += values[4] as? [AXUIElement] ?? []
      }
      level = next
    }
    return found
  }

  private func get(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success ? value : nil
  }
}
