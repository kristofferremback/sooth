// Notices the shortcut, pastes, and reads what is on the screen, for macOS. src/main/helper.ts says what goes in and out:
// one JSON object on a line. Whatever else is typed stays in here.
import AppKit

/** What the helper is started with to only answer that, with how it ends. */
let IS_ALLOWED = "is-allowed"
if CommandLine.arguments.contains(IS_ALLOWED) { exit(mayType() ? 0 : 1) }

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)

// For every element, as it doesn't go from one to those that it leads to.
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 0.1)
let keys = Keys()
let paster = Paster()

func obey(_ command: [String: Any]) {
  let id = command["id"] as? Int ?? 0
  switch command["do"] as? String {
  case "watch": keys.watch(Shortcut(command))
  case "capture": keys.capture(command["on"] as? Bool ?? false)
  case "point": keys.pointed(atStone: command["atStone"] as? Bool ?? false)
  case "ask": askToType()
  case "read":
    let app = NSWorkspace.shared.frontmostApplication
    let deadline = Date(timeIntervalSinceNow: (command["withinMs"] as? Double ?? 200) / 1_000)
    let withTexts = command["texts"] as? Bool ?? false
    Reader.queue.async { say(["id": id].merging(Reader(app, deadline).read(withTexts)) { $1 }) }
  case "paste":
    let front = NSWorkspace.shared.frontmostApplication
    let text = command["text"] as? String ?? ""
    Reader.queue.async {
      let canType = mayType() && Reader(front, Date(timeIntervalSinceNow: 0.2)).canType()
      DispatchQueue.main.async {
        guard canType else { return say(["id": id, "pasted": false]) }
        paster.paste(text) { say(["id": id, "pasted": $0]) }
      }
    }
  case "wait": paster.wait { say(["id": id]) }
  default: break
  }
}

private let output = NSLock()
func say(_ message: [String: Any]) {
  guard var line = try? JSONSerialization.data(withJSONObject: message) else { return }
  line.append(0x0A)
  output.withLock { FileHandle.standardOutput.write(line) }
}

// Without Sooth there is nobody to do anything for.
signal(SIGPIPE, SIG_DFL)
Thread.detachNewThread {
  while let line = readLine() {
    guard let command = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { continue }
    DispatchQueue.main.async { obey(command) }
  }
  exit(0)
}
app.run()
