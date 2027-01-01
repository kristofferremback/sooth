import { expect, onTestFinished } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sealForLink } from "@sooth/crypto"
import { readLinkKey } from "@sooth/protocol"
import { completion, TestServer, type TestUser } from "../../server/test/harness"
import { TAP_MS } from "../src/main/press"
import type { DesktopState, WindowBridge } from "../src/shared"
import type { Desk } from "./desk"
import { Page } from "./page"
import { until } from "./until"

const DESKTOP = join(import.meta.dir, "..")
const isLinux = process.platform === "linux"
/** A packaged app, which a Mac needs to have as it ties what is allowed to it. Or else the one that was built last. */
const { SOOTH_APP } = process.env
const APP = SOOTH_APP ? [SOOTH_APP] : [(await import("electron")).default as unknown as string, join(DESKTOP, "dist")]
/** What the microphone hears: a tone that never ends. */
const TONE = join(mkdtempSync(join(tmpdir(), "sooth-tone-")), "tone.wav")
writeFileSync(TONE, tone())

/** The app as someone has it on their computer, with a server of its own. */
export class Computer {
  private readonly dir = mkdtempSync(join(tmpdir(), "sooth-desktop-"))
  private readonly log = join(this.dir, "log")
  private readonly opened = join(this.dir, "opened")
  private readonly problems: string[] = []
  private readonly expected: RegExp[] = []
  private app: Bun.Subprocess | null = null
  private debugger = ""
  private current: { id: string; page: Page } | null = null
  server!: TestServer
  stone!: Page
  user!: TestUser

  static async start(latestVersion: string | null = null, zip: string | null = null): Promise<Computer> {
    const computer = new Computer()
    // Before the server is made, which goes when this has.
    onTestFinished(async () => {
      await computer.quit()
      computer.problems.push(...(readFileSync(computer.log, "utf8").match(/^.* failed: .*$/gm) ?? []))
      rmSync(computer.dir, { recursive: true, force: true })
      const isExpected = (problem: string) => computer.expected.some((expected) => expected.test(problem))
      expect(computer.problems.filter((problem) => !isExpected(problem))).toEqual([])
    })
    computer.server = new TestServer()
    computer.server.releases.latest = latestVersion
    computer.server.releases.zip = zip
    // Opus isn't exact, so the words can't be told from the sound.
    computer.server.provider.hears = 1
    computer.server.openRouter.answer = () => completion("Zebra1.")
    // The app looks for a new version as soon as it starts.
    await computer.server.ready
    await computer.open()
    return computer
  }

  /** With someone signed in who can dictate. */
  static async ready(mayType = true): Promise<Computer> {
    const computer = await Computer.start()
    const user = (computer.user = await computer.server.createUser())
    await computer.server.useFakeProvider(user.cookie, user.identity)
    await computer.signIn(user)
    expect((await computer.state()).allowed).toEqual({ microphone: true, typing: mayType })
    return computer
  }

  async open(): Promise<void> {
    if (isLinux) {
      // What opens a link here.
      writeFileSync(join(this.dir, "xdg-open"), `#!/bin/sh\nprintf %s "$1" > "${this.opened}"\n`, { mode: 0o755 })
    }
    writeFileSync(this.log, "")
    const args = [
      `--user-data-dir=${join(this.dir, "data")}`,
      "--remote-debugging-port=0",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${TONE}`,
      // Its sandbox keeps it from hearing a file.
      "--disable-features=AudioServiceSandbox",
      // Nor does it have one on Linux before it is installed, as root has to own that.
      ...(isLinux && !SOOTH_APP ? ["--no-sandbox"] : []),
      // A virtual screen has nothing to draw with.
      "--disable-gpu",
    ]
    if (isLinux) {
      const env = { ...process.env, SOOTH_SERVER: this.server.baseUrl, PATH: `${this.dir}:${process.env.PATH}` }
      this.app = Bun.spawn([...APP, ...args], { env, stdout: "ignore", stderr: Bun.file(this.log) })
    } else {
      // Started by anything else, it would have what that is allowed.
      const how = ["-n", "-W", "--stderr", this.log, "--env", `SOOTH_SERVER=${this.server.baseUrl}`]
      this.app = Bun.spawn(["open", ...how, ...APP, "--args", ...args])
    }
    const listening = () => readFileSync(this.log, "utf8").match(/DevTools listening on ws:\/\/([^/]+)/)
    this.debugger = (await until(listening, "the app to start", 20_000))[1]!
    this.stone = (await this.find((url) => url.includes("/stone/"))).page
    await until(() => this.stone.shows("body:not([inert]) #pebble"), "the stone")
  }

  /** The way someone does it, who may still have a take on its way. */
  async quit(): Promise<void> {
    if (!this.app) return
    const { app } = this
    this.app = null
    if (isLinux) app.kill("SIGTERM")
    else await Bun.$`pkill -TERM -f ${this.program}`.nothrow()
    if (await Promise.race([app.exited.then(() => false), Bun.sleep(60_000).then(() => true)])) {
      throw new Error(`Sooth didn't quit. ${isLinux ? "" : await this.whatItDoes()}`)
    }
  }

  private get program(): string {
    return `MacOS/Sooth --user-data-dir=${this.dir}`
  }

  /** It has once kept running on a Mac, and nothing told why. */
  private async whatItDoes(): Promise<string> {
    const processes = await Bun.$`ps -axo pid,ppid,etime,command | grep -E "Sooth|ShipIt|/usr/bin/security"`
      .nothrow()
      .text()
    const stacks = await Bun.$`sample $(pgrep -f ${this.program} | head -1) 1`.nothrow().text()
    return `${processes}\n${stacks.slice(0, 20_000)}`
  }

  private async find(wanted: (url: string) => boolean): Promise<{ id: string; page: Page }> {
    const target = await until(async () => {
      const targets = (await (await fetch(`http://${this.debugger}/json/list`)).json()) as Record<string, string>[]
      return targets.find(({ url }) => url!.startsWith("sooth://app/") && wanted(url!))
    }, "a page")
    const { id, webSocketDebuggerUrl } = target
    if (this.current && this.current.id === id) return this.current
    return { id: id!, page: await Page.open(webSocketDebuggerUrl!, this.problems) }
  }

  /** The window, not the stone. */
  async window(): Promise<Page> {
    this.current = await this.find((url) => !url.includes("/stone/"))
    return this.current.page
  }

  async state(): Promise<DesktopState> {
    return (await this.window()).run(() => (window as unknown as { sooth: WindowBridge }).sooth.state())
  }

  /** The link that the app opens in the browser. */
  private async openedLink(): Promise<URL> {
    const { url } = await until(async () => (await this.state()).linking, "a code")
    await this.opensInBrowser(url)
    return new URL(url)
  }

  /** On a Mac nothing tells. */
  async opensInBrowser(url: string): Promise<void> {
    if (isLinux) await until(() => existsSync(this.opened) && readFileSync(this.opened, "utf8") === url, url)
  }

  /** Someone signs in, and says yes in a browser that has the key. */
  async signIn(user: TestUser, withKey = true): Promise<void> {
    await (await this.window()).press("Sign in")
    const link = await this.openedLink()
    const sealedKey = withKey ? await sealForLink(readLinkKey(link.hash)!, user.recoveryKey) : null
    const answer = { userCode: link.searchParams.get("code")!, allow: true, sealedKey }
    expect((await this.server.request("POST", "/api/device/approve", user.cookie, answer)).ok).toBe(true)
    if (withKey) await until(async () => (await this.state()).account?.recoveryKey, "the key")
  }

  /** Until the first word is on the screen, and the shortcut has been held for longer than a tap. */
  async hears(): Promise<void> {
    await this.stone.see("zebra1")
    await Bun.sleep(TAP_MS)
  }

  /** With the real pointer. */
  async click(desk: Desk, selector: string): Promise<void> {
    await until(() => this.stone.shows(selector), selector)
    const { x, y } = await this.middleOf(selector)
    await desk.click(x, y)
  }

  /** What the test caused by itself. */
  forgive(expected: RegExp): void {
    this.expected.push(expected)
  }

  /** Where something on the stone's page is on the screen, once it stands still. */
  async middleOf(selector: string): Promise<{ x: number; y: number }> {
    let last = await this.placeOf(selector)
    return until(async () => {
      await Bun.sleep(60)
      const place = await this.placeOf(selector)
      const still = place.x === last.x && place.y === last.y
      last = place
      return still && place
    }, `${selector} to stand still`)
  }

  private placeOf(selector: string): Promise<{ x: number; y: number }> {
    return this.stone.run((selector) => {
      const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect()
      return { x: Math.round(screenX + x + width / 2), y: Math.round(screenY + y + height / 2) }
    }, selector)
  }
}

function tone(): Uint8Array {
  const [rate, seconds] = [48_000, 2]
  const file = Buffer.alloc(44 + rate * seconds * 2)
  file.write("RIFF")
  file.writeUInt32LE(file.length - 8, 4)
  file.write("WAVEfmt ", 8)
  file.writeUInt32LE(16, 16)
  file.writeUInt16LE(1, 20)
  file.writeUInt16LE(1, 22)
  file.writeUInt32LE(rate, 24)
  file.writeUInt32LE(rate * 2, 28)
  file.writeUInt16LE(2, 32)
  file.writeUInt16LE(16, 34)
  file.write("data", 36)
  file.writeUInt32LE(rate * seconds * 2, 40)
  for (let i = 0; i < rate * seconds; i++) {
    file.writeInt16LE(Math.round(12_000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2)
  }
  return file
}
