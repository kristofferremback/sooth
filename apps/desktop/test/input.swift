// Real keys and a real pointer for the tests on a Mac, as `xdotool` has on Linux.
import AppKit
import Carbon.HIToolbox

let MODIFIERS: [String: (key: Int, flag: CGEventFlags)] = [
  "fn": (kVK_Function, .maskSecondaryFn), "control": (kVK_Control, .maskControl), "option": (kVK_Option, .maskAlternate),
]
let KEYS = ["a": kVK_ANSI_A, "f8": kVK_F8, "Escape": kVK_Escape]
let source = CGEventSource(stateID: .hidSystemState)

func press(_ name: String, _ isDown: Bool) {
  var flags = CGEventSource.flagsState(.combinedSessionState).intersection([.maskSecondaryFn, .maskControl, .maskAlternate])
  let modifier = MODIFIERS[name]
  let event = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(modifier?.key ?? KEYS[name]!), keyDown: isDown)!
  if let modifier {
    event.type = .flagsChanged
    if isDown { flags.insert(modifier.flag) } else { flags.remove(modifier.flag) }
  }
  event.flags = flags
  event.post(tap: .cghidEventTap)
  usleep(20_000)
}

func mouse(_ type: CGEventType, _ point: CGPoint) {
  let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: .left)!
  if type != .mouseMoved { event.setIntegerValueField(.mouseEventClickState, value: 1) }
  event.post(tap: .cghidEventTap)
  usleep(30_000)
}

// Without it, macOS lets a short sleep take five times as long.
let activity = ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .latencyCritical], reason: "Keys")
let arguments = Array(CommandLine.arguments.dropFirst(2))
let numbers = arguments.compactMap(Double.init)
switch CommandLine.arguments[1] {
case "down": arguments.forEach { press($0, true) }
case "up": arguments.reversed().forEach { press($0, false) }
case "tap":
  for _ in 0..<Int(numbers[0]) {
    arguments.dropFirst().forEach { press($0, true) }
    arguments.dropFirst().reversed().forEach { press($0, false) }
  }
case "move": mouse(.mouseMoved, CGPoint(x: numbers[0], y: numbers[1]))
case "click":
  let point = CGPoint(x: numbers[0], y: numbers[1])
  mouse(.mouseMoved, point)
  // Nobody clicks the moment they get there, and the stone's window takes clicks only once it knows that they are.
  usleep(150_000)
  mouse(.leftMouseDown, point)
  mouse(.leftMouseUp, point)
case "drag":
  let (from, to) = (CGPoint(x: numbers[0], y: numbers[1]), CGPoint(x: numbers[2], y: numbers[3]))
  mouse(.mouseMoved, from)
  mouse(.leftMouseDown, from)
  for step in 1...10 {
    let part = CGFloat(step) / 10
    mouse(.leftMouseDragged, CGPoint(x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part))
  }
  mouse(.leftMouseUp, to)
case "pointer":
  // The system's own pictures of it aren't the same bytes, but point with the same place.
  let now = NSCursor.currentSystem?.hotSpot
  print(now == NSCursor.pointingHand.hotSpot ? "hand" : now == NSCursor.arrow.hotSpot ? "arrow" : "\(String(describing: now))")
default: exit(2)
}
