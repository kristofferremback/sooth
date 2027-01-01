import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium, type Browser, type Page } from "playwright-core"
import { until } from "./until"

const isMac = process.platform === "darwin"
const SCREEN = { width: 1600, height: 1000 }
const FIELDS = `<!doctype html><title>Notes</title>
<textarea id="text" style="width:600px;height:300px"></textarea>
<button id="nothing">Not a field</button>`

/** A screen with real keys, a real pointer and another app to write in. On a Mac that is the one that is there. */
export class Desk {
  private constructor(
    private readonly processes: Bun.Subprocess[],
    private readonly notes: Browser,
    /** What X11 calls its window. */
    private readonly window: string,
    readonly page: Page,
  ) {}

  static async open(): Promise<Desk> {
    const processes: Bun.Subprocess[] = []
    if (isMac) await run(["xcrun", "swiftc", join(import.meta.dir, "input.swift"), "-o", INPUT])
    else {
      const size = `${SCREEN.width}x${SCREEN.height}x24`
      const screen = Bun.spawn(["Xvfb", "-displayfd", "1", "-screen", "0", size], { stderr: "ignore" })
      const { value } = await screen.stdout.getReader().read()
      process.env.DISPLAY = `:${new TextDecoder().decode(value).trim()}`
      processes.push(
        screen,
        Bun.spawn(["xfwm4", "--compositor=off"], { env: process.env, stdout: "ignore", stderr: "ignore" }),
      )
    }
    const args = ["--window-position=0,0", "--window-size=800,600", "--no-first-run"]
    const notes = await chromium.launch({ channel: "chrome", headless: false, args })
    const page = await notes.newPage({ viewport: null })
    await page.setContent(FIELDS)
    const window = isMac ? "" : (await Bun.$`xdotool search --sync --name ${"Notes - Google Chrome"}`.text()).trim()
    // The window manager takes a moment before it does anything.
    if (!isMac)
      await until(
        async () => !(await Bun.$`xdotool windowactivate ${window}`.quiet().nothrow()).exitCode,
        "a window manager",
      )
    return new Desk(processes, notes, window, page)
  }

  async close(): Promise<void> {
    await this.notes.close()
    for (const process of this.processes) process.kill()
  }

  /** Puts the cursor in an empty field of the other app. */
  async write(id: "text" | "nothing", text = ""): Promise<void> {
    await this.page.bringToFront()
    if (!isMac) await act("windowactivate", this.window)
    if (id !== "nothing") await this.page.locator(`#${id}`).fill(text)
    const box = await this.page.evaluate((id) => {
      const { x, y } = document.getElementById(id)!.getBoundingClientRect()
      return { x: x + screenX, y: y + screenY + outerHeight - innerHeight }
    }, id)
    await until(async () => {
      // Sooth's window comes to the front once someone has signed in, perhaps only now.
      if (isMac) await run(["open", "-a", "Google Chrome"])
      return isInFront()
    }, "the other app to be in front")
    await this.click(box.x + 20, box.y + 10)
    await this.page.waitForFunction((id) => document.activeElement?.id === id, id)
  }

  read = (): Promise<string> => this.page.locator("#text").inputValue()

  /** Nothing that has the focus takes any text. */
  async nowhere(): Promise<void> {
    await this.write("nothing")
    // A browser reads what is pasted before it knows that there is no field, so nothing at all has to have the focus.
    if (!isMac) await act("getactivewindow", "windowminimize")
  }

  async copy(text: string): Promise<void> {
    await this.write("text", text)
    await this.page.keyboard.press(isMac ? "Meta+A" : "Control+A")
    await this.page.keyboard.press(isMac ? "Meta+C" : "Control+C")
  }

  async pasted(): Promise<string> {
    await this.write("text")
    await this.page.keyboard.press(isMac ? "Meta+V" : "Control+V")
    return this.read()
  }

  /** The shortcut as it is at first. */
  holdShortcut = () => this.keys("down", ...SHORTCUT)
  letGoOfShortcut = () => this.keys("up", ...SHORTCUT)
  /** All at once, as starting a program for every key can take longer than there is between two taps. */
  tapShortcut(times = 1): Promise<void> {
    if (isMac) return act("tap", times, ...SHORTCUT)
    return act(...Array.from({ length: times }, () => ["keydown", ...SHORTCUT, "keyup", ...SHORTCUT]).flat())
  }

  keys(which: "down" | "up", ...keys: string[]): Promise<void> {
    return isMac ? act(which, ...keys) : act(`key${which}`, ...keys)
  }

  click(x: number, y: number): Promise<void> {
    return isMac ? act("click", x, y) : act("mousemove", x, y, "click", 1)
  }

  /** Moves it there, in two steps, as one alone can be missed. */
  async point(x: number, y: number): Promise<void> {
    if (isMac) return act("move", x, y)
    await act("mousemove", x + 2, y + 2, "mousemove", x, y)
  }

  /** What the pointer looks like, on a Mac. */
  async pointer(): Promise<string> {
    return (await Bun.$`${INPUT} pointer`.text()).trim()
  }

  async drag(from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
    if (isMac) return act("drag", from.x, from.y, to.x, to.y)
    await act("mousemove", from.x, from.y, "mousedown", 1)
    for (let step = 1; step <= 10; step++) {
      const at = (key: "x" | "y") => Math.round(from[key] + ((to[key] - from[key]) * step) / 10)
      await act("mousemove", at("x"), at("y"))
      await Bun.sleep(16)
    }
    await act("mouseup", 1)
  }

  async screenshot(path: string): Promise<void> {
    await run(isMac ? ["screencapture", "-x", path] : ["import", "-window", "root", path])
  }
}

const SHORTCUT = isMac ? ["fn", "control", "option"] : ["ctrl", "alt"]
/** What makes real keys and a real pointer. */
const INPUT = isMac ? join(mkdtempSync(join(tmpdir(), "sooth-input-")), "input") : "xdotool"
const act = (...args: (string | number)[]) => run([INPUT, ...args.map(String)])

/** Whether Chrome is what gets the keys. */
async function isInFront(): Promise<boolean> {
  const front = isMac
    ? Bun.$`lsappinfo info -only name $(lsappinfo front)`
    : Bun.$`xdotool getactivewindow getwindowname`
  return (await front.nothrow().quiet().text()).includes("Google Chrome")
}

async function run(command: string[]): Promise<void> {
  const { exitCode, stderr } = await Bun.$`${command}`.quiet().nothrow()
  if (exitCode) throw new Error(`${command.join(" ")}: ${stderr.toString()}`)
}
