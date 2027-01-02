import AppKit
import Carbon.HIToolbox

/** In the order in which they are shown. */
private let MODIFIERS: [(name: String, flag: CGEventFlags)] = [
  ("fn", .maskSecondaryFn), ("control", .maskControl), ("option", .maskAlternate), ("shift", .maskShift),
  ("command", .maskCommand),
]
private let ALL = MODIFIERS.reduce(CGEventFlags()) { $0.union($1.flag) }
private let FUNCTION_KEYS: [Int: String] = [
  kVK_F1: "F1", kVK_F2: "F2", kVK_F3: "F3", kVK_F4: "F4", kVK_F5: "F5", kVK_F6: "F6", kVK_F7: "F7", kVK_F8: "F8",
  kVK_F9: "F9", kVK_F10: "F10", kVK_F11: "F11", kVK_F12: "F12", kVK_F13: "F13", kVK_F14: "F14", kVK_F15: "F15",
  kVK_F16: "F16", kVK_F17: "F17", kVK_F18: "F18", kVK_F19: "F19", kVK_F20: "F20",
]
private let NAMED_KEYS: [Int: String] = [
  kVK_Space: "Space", kVK_Return: "Return", kVK_Tab: "Tab", kVK_Escape: "Esc", kVK_Delete: "Delete",
  kVK_ForwardDelete: "Forward Delete", kVK_LeftArrow: "←", kVK_RightArrow: "→", kVK_UpArrow: "↑", kVK_DownArrow: "↓",
  kVK_Home: "Home", kVK_End: "End", kVK_PageUp: "Page Up", kVK_PageDown: "Page Down", kVK_ANSI_KeypadEnter: "Enter",
]

struct Shortcut {
  var modifiers = CGEventFlags()
  var key: Int?

  init() {}

  init(_ command: [String: Any]) {
    let names = command["modifiers"] as? [String] ?? []
    modifiers = MODIFIERS.filter { names.contains($0.name) }.reduce(CGEventFlags()) { $0.union($1.flag) }
    key = (command["key"] as? [String: Any])?["code"] as? Int
  }
}

/** Marks the keys that the helper presses itself. */
let OURS: Int64 = 0x5007_4000

/**
 * Sees every key before the app in front does. It has a thread of its own, as typing anywhere waits for it: nothing in
 * `handle` may take long.
 */
final class Keys {
  private var loop: CFRunLoop!
  private var tap: CFMachPort?
  private var source: CFRunLoopSource?

  // Only that thread uses what follows.
  private var shortcut = Shortcut()
  private var held = CGEventFlags()
  private var isDown = false
  private var isOverStone = false
  /** Its going down was kept from the app in front, so its going up has to be too. */
  private var swallowed: Int?
  private var capturing = false
  private var captured = Shortcut()
  private var pressed = Set<Int>()

  private var wasAllowed: Bool?
  private var isAsking = false
  private var hasToAskAgain = false
  private var askedAt = Date.distantPast

  init() {
    let started = DispatchSemaphore(value: 0)
    let thread = Thread { [self] in
      loop = CFRunLoopGetCurrent()
      // Keeps the loop running while there is no tap.
      CFRunLoopAddSource(loop, CFMachPortCreateRunLoopSource(nil, CFMachPortCreate(nil, nil, nil, nil), 0), .commonModes)
      started.signal()
      CFRunLoopRun()
    }
    thread.qualityOfService = .userInteractive
    thread.start()
    started.wait()
    check()
    // The system doesn't tell. A tap that isn't allowed any more has to go, as it can hold up all typing.
    Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [self] _ in check() }
    // Except for this, about some app or other.
    DistributedNotificationCenter.default().addObserver(
      forName: Notification.Name("com.apple.accessibility.api"), object: nil, queue: .main
    ) { [self] _ in
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in askNewProcess() }
    }
  }

  func watch(_ shortcut: Shortcut) {
    perform { [self] in
      self.shortcut = shortcut
      isDown = false
    }
  }

  func capture(_ on: Bool) {
    perform { [self] in
      capturing = on
      captured = Shortcut()
      pressed = []
    }
  }

  func pointed(atStone isOver: Bool) {
    perform { [self] in isOverStone = isOver }
  }

  private func perform(_ work: @escaping () -> Void) {
    CFRunLoopPerformBlock(loop, CFRunLoopMode.commonModes.rawValue, work)
    CFRunLoopWakeUp(loop)
  }

  private func check() {
    let isAllowed = mayType()
    if isAllowed, tap == nil { start() }
    if !isAllowed { stop() }
    let works = isAllowed && tap != nil
    if works != wasAllowed { say(["event": "allowed", "allowed": works]) }
    wasAllowed = works
    if !isAllowed, askedAt.timeIntervalSinceNow < -3 { askNewProcess() }
  }

  /** This one may keep the answer that it got first. Sooth starts another when it ends. */
  private func askNewProcess() {
    hasToAskAgain = isAsking
    if isAsking { return }
    isAsking = true
    askedAt = Date()
    let process = Process()
    process.executableURL = Bundle.main.executableURL
    process.arguments = [IS_ALLOWED]
    process.terminationHandler = { process in
      if (process.terminationStatus == 0) != mayType() { exit(0) }
      DispatchQueue.main.async { [self] in
        isAsking = false
        if hasToAskAgain { askNewProcess() }
      }
    }
    do { try process.run() } catch { isAsking = false }
  }

  private func start() {
    let types: [CGEventType] = [.keyDown, .keyUp, .flagsChanged, .leftMouseDown, .leftMouseUp]
    tap = CGEvent.tapCreate(
      tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap,
      eventsOfInterest: types.reduce(0) { $0 | 1 << $1.rawValue },
      callback: { _, type, event, keys in
        let isKept = Unmanaged<Keys>.fromOpaque(keys!).takeUnretainedValue().handle(type, event)
        return isKept ? nil : Unmanaged.passUnretained(event)
      },
      userInfo: Unmanaged.passUnretained(self).toOpaque())
    guard let tap else { return }
    source = CFMachPortCreateRunLoopSource(nil, tap, 0)
    CFRunLoopAddSource(loop, source, .commonModes)
  }

  private func stop() {
    guard let tap else { return }
    CGEvent.tapEnable(tap: tap, enable: false)
    CFMachPortInvalidate(tap)
    self.tap = nil
    perform { [self] in isDown = false }
  }

  /** True keeps the event from everything else. */
  private func handle(_ type: CGEventType, _ event: CGEvent) -> Bool {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
      // What happened meanwhile is unknown, and a key that went up would never come.
      if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
      held = CGEventSource.flagsState(.hidSystemState).intersection(ALL)
      letGo()
      return false
    }
    if type == .leftMouseDown || type == .leftMouseUp {
      // With control and option, as in the shortcut that someone may be holding, a click on the stone would make Sooth the
      // app in front, which takes the cursor from the one that they write in. The system does that before Sooth gets the
      // click. With control alone it would be one of the right button.
      if isOverStone { event.flags.subtract(ALL) }
      return false
    }
    if event.getIntegerValueField(.eventSourceUserData) == OURS { return false }
    let key = Int(event.getIntegerValueField(.keyboardEventKeycode))
    if type == .flagsChanged {
      // Not from other events: the arrow keys say that fn is held.
      let before = held
      held = event.flags.intersection(ALL)
      changed(from: before)
      return false
    }
    let isRepeat = event.getIntegerValueField(.keyboardEventAutorepeat) != 0
    return type == .keyDown ? keyDown(key, isRepeat) : keyUp(key)
  }

  private func changed(from before: CGEventFlags) {
    if capturing {
      captured.modifiers.formUnion(held)
      return captureEnded()
    }
    if isDown {
      if !held.isSuperset(of: shortcut.modifiers) { letGo() } else if !held.isSubset(of: before) { tell("other") }
    } else if shortcut.key == nil, held == shortcut.modifiers, !held.isSubset(of: before) {
      isDown = true
      tell("down")
    }
  }

  private func keyDown(_ key: Int, _ isRepeat: Bool) -> Bool {
    if capturing {
      pressed.insert(key)
      captured.key = key
      return true
    }
    if key == shortcut.key, held == shortcut.modifiers {
      if !isDown, !isRepeat {
        isDown = true
        tell("down")
      }
      swallowed = key
      return true
    }
    if isDown, !isRepeat { tell("other") }
    return swallowed == key
  }

  private func keyUp(_ key: Int) -> Bool {
    if capturing {
      pressed.remove(key)
      captureEnded()
      return true
    }
    if key == shortcut.key { letGo() }
    if swallowed != key { return false }
    swallowed = nil
    return true
  }

  private func tell(_ event: String) {
    say(["event": event, "at": ProcessInfo.processInfo.systemUptime * 1_000])
  }

  private func letGo() {
    if isDown { tell("up") }
    isDown = false
  }

  private func captureEnded() {
    guard held.isEmpty, pressed.isEmpty else { return }
    defer { captured = Shortcut() }
    if captured.modifiers.isEmpty, captured.key == kVK_Escape {
      capturing = false
      return say(["event": "captured", "shortcut": NSNull()])
    }
    // A letter by itself would make it impossible to type.
    let isFunctionKey = captured.key.map { FUNCTION_KEYS[$0] != nil } ?? false
    guard !captured.modifiers.isEmpty || isFunctionKey else { return }
    capturing = false
    let (modifiers, key) = (captured.modifiers, captured.key)
    DispatchQueue.main.async {
      let names = MODIFIERS.filter { modifiers.contains($0.flag) }.map(\.name)
      let shown: Any = key.map { ["code": $0, "name": nameOf($0)] as [String: Any] } ?? NSNull()
      say(["event": "captured", "shortcut": ["modifiers": names, "key": shown] as [String: Any]])
    }
  }
}

private func nameOf(_ key: Int) -> String {
  FUNCTION_KEYS[key] ?? NAMED_KEYS[key] ?? typed(key)?.uppercased() ?? "Key \(key)"
}

/** The key that types this letter on the keyboard that someone has now. */
func keyThatTypes(_ letter: String) -> Int? {
  (0..<128).first { typed($0) == letter }
}

/** Only on the main thread, where the system wants to be asked about keyboards. */
private func typed(_ key: Int) -> String? {
  guard let keyboard = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
    let property = TISGetInputSourceProperty(keyboard, kTISPropertyUnicodeKeyLayoutData)
  else { return nil }
  let layout = Unmanaged<CFData>.fromOpaque(property).takeUnretainedValue() as Data
  var dead: UInt32 = 0
  var length = 0
  var characters = [UniChar](repeating: 0, count: 4)
  let status = layout.withUnsafeBytes {
    UCKeyTranslate(
      $0.bindMemory(to: UCKeyboardLayout.self).baseAddress, UInt16(key), UInt16(kUCKeyActionDisplay), 0,
      UInt32(LMGetKbdType()), OptionBits(kUCKeyTranslateNoDeadKeysMask), &dead, characters.count, &length, &characters)
  }
  let text = String(utf16CodeUnits: characters, count: length)
  return status == noErr && !text.trimmingCharacters(in: .controlCharacters).isEmpty ? text : nil
}
