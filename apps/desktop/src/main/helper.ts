import { spawn, type ChildProcessByStdio } from "node:child_process"
import { createInterface } from "node:readline"
import type { Readable, Writable } from "node:stream"
import type { Shortcut } from "../shared"
import { log } from "./log"

const RESTART_MS = 2_000
/** For someone to paste. What takes longer has gone wrong. */
const PASTE_WITHIN_MS = 5_000

/** What the helper says by itself, one JSON object on a line. */
type HelperEvent =
  | { event: "allowed"; allowed: boolean }
  /** The shortcut, or any other key. `at` is in milliseconds, but not since any known time. */
  | { event: "down" | "up" | "other"; at: number }
  /** Null for someone who pressed Escape instead. */
  | { event: "captured"; shortcut: Shortcut | null }
type HelperAnswer = { id: number } & Record<string, unknown>

/** The app in front, and the field in it that has the cursor. */
export interface Screen {
  app: string
  /** It takes a password, so nothing in it was read. */
  secure: boolean
  before: string
  after: string
  /** What typing would replace. Only its beginning when it is longer than a take may have it. */
  selected: string
  /** What else can be read in its window. Only when asked for. */
  texts: string[]
}
const NOTHING: Screen = { app: "", secure: false, before: "", after: "", selected: "", texts: [] }

interface HelperListener {
  down(at: number): void
  up(at: number): void
  other(at: number): void
  captured(shortcut: Shortcut | null): void
  /** Whether the system lets it see keys, paste and read. */
  allowed(allowed: boolean): void
}

/**
 * The small program for what Electron can't do: noticing that keys are held and let go, pasting into other apps, and
 * reading what they show. There is one for every system, and they all speak these lines.
 */
export class Helper {
  private child: ChildProcessByStdio<Writable, Readable, null> | null = null
  private readonly asked = new Map<number, (answer: HelperAnswer | null) => void>()
  private lastId = 0
  private stopped = false

  constructor(
    private readonly program: string[],
    private readonly listener: HelperListener,
    private shortcut: Shortcut,
  ) {
    this.start()
  }

  watch(shortcut: Shortcut): void {
    this.shortcut = shortcut
    this.send({ do: "watch", ...shortcut })
  }

  /** The next keys that are held together are told as `captured`, and until then the shortcut does nothing. */
  capture(on: boolean): void {
    this.send({ do: "capture", on })
  }

  /** On a Mac, where a click on the stone may not look like one with the keys of the shortcut. */
  point(atStone: boolean): void {
    this.send({ do: "point", atStone })
  }

  /** Lets the system ask for permission. */
  ask(): void {
    this.send({ do: "ask" })
  }

  /** Gives up after `withinMs`: a take can do without. */
  async read(withTexts: boolean, withinMs: number): Promise<Screen> {
    const answer = await this.request({ do: "read", texts: withTexts, withinMs: Math.round(withinMs * 0.8) }, withinMs)
    return { ...NOTHING, ...answer }
  }

  /** Into whatever has the cursor. False when nothing took it. The clipboard is as it was afterwards. */
  async paste(text: string): Promise<boolean> {
    const answer = await this.request({ do: "paste", text }, PASTE_WITHIN_MS)
    return answer?.pasted === true
  }

  /** Resolves when the clipboard is as it was before the last `paste`. */
  async clipboardIsBack(): Promise<void> {
    await this.request({ do: "wait" }, PASTE_WITHIN_MS)
  }

  stop(): void {
    this.stopped = true
    this.child?.kill()
  }

  private request(command: object, withinMs: number): Promise<HelperAnswer | null> {
    const id = ++this.lastId
    return new Promise((resolve) => {
      const timer = setTimeout(() => answered(null), withinMs)
      const answered = (answer: HelperAnswer | null) => {
        clearTimeout(timer)
        this.asked.delete(id)
        resolve(answer)
      }
      this.asked.set(id, answered)
      if (!this.send({ id, ...command })) answered(null)
    })
  }

  private send(command: object): boolean {
    if (!this.child?.stdin.writable) return false
    this.child.stdin.write(`${JSON.stringify(command)}\n`)
    return true
  }

  private start(): void {
    const [command, ...args] = this.program
    const child = spawn(command!, args, { stdio: ["pipe", "pipe", "ignore"] })
    this.child = child
    // Both come with an exit, which says enough.
    child.on("error", (error) => log("Starting the helper", error))
    child.stdin.on("error", () => {})
    child.on("close", () => {
      this.child = null
      for (const answered of this.asked.values()) answered(null)
      if (this.stopped) return
      this.listener.allowed(false)
      setTimeout(() => this.start(), RESTART_MS)
    })
    createInterface({ input: child.stdout }).on("line", (line) => {
      const message = JSON.parse(line) as HelperEvent | HelperAnswer
      if ("id" in message) this.asked.get(message.id)?.(message)
      else this.tell(message)
    })
    this.watch(this.shortcut)
  }

  private tell(message: HelperEvent): void {
    if (message.event === "allowed") this.listener.allowed(message.allowed)
    else if (message.event === "captured") this.listener.captured(message.shortcut)
    else this.listener[message.event](message.at)
  }
}
