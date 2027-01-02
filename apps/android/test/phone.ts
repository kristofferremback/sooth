import { join } from "node:path"
import type { DeviceStart } from "@sooth/protocol"

export const APP = "build.seer.sooth"
const FIELDS = "build.seer.sooth.fields"
const SERVICE = `${APP}/${APP}.BubbleService`
const LISTENER = `${APP}/${APP}.TestListener`
const PIN = "1234"
const BUILT = join(import.meta.dir, "../android")

export type Size = "MINIMAL" | "SMALL" | "FULL"
/** `stone` is the round one. The long one has the cross, the mouth and the tick. */
type Target = "stone" | "cross" | "mouth" | "tick" | "words" | "close"

/** What the debug build tells about itself. */
export interface Inside {
  state: "None" | "Rest" | "Recording" | "Waiting" | "Done" | "Noticing"
  stuck: boolean
  /** The one that the next take has too. */
  size: Size
  settled?: string
  tidied?: string
  problem?: string
  notice?: string
  targets: Partial<Record<Target, [number, number]>>
  signedIn: boolean
  unlocked: boolean
  /** While it waits for the browser. */
  pendingSignIn?: DeviceStart
  /** What TalkBack was told to say since the app was started, if `switchBubble` was told to listen. */
  said: string[]
  unsent: number
  recent: string[]
  /** Google Play asks whether to get the new version. */
  playAsks: boolean
  /** Google Play is putting the new version in its place. */
  updating: boolean
}

/** Something on the screen, and the middle of it. */
interface Thing {
  names: string[]
  at: [number, number]
  /** Left, top, right and bottom. */
  box: number[]
}

/** An emulator over adb. */
export class Phone {
  private constructor(private readonly serial: string) {}

  /** Never a real phone, whose data [install] would clear. */
  static async connect(serial = process.env.SOOTH_EMULATOR ?? "emulator-5584"): Promise<Phone> {
    if (!serial.startsWith("emulator-")) throw new Error(`${serial} is not an emulator`)
    const phone = new Phone(serial)
    if ((await phone.adb("get-state")).trim() !== "device") throw new Error(`${serial} isn't ready`)
    return phone
  }

  /** What Gradle built, as if it had never been there. The bubble is off, and nothing is allowed. */
  async install(): Promise<void> {
    await this.switchBubble(false)
    // Not `pm clear`, after which Android may switch the service off a moment after it was switched on.
    const installed = (await this.shell("pm list packages")).split("\n")
    if (installed.includes(`package:${APP}`)) await this.adb("uninstall", APP)
    for (const name of ["app", "fields"]) {
      await this.adb("install", "-r", "-t", join(BUILT, `${name}/build/outputs/apk/debug/${name}-debug.apk`))
    }
  }

  /** Everything that Sooth needs from Android. */
  async allowAll(): Promise<void> {
    for (const permission of ["RECORD_AUDIO", "POST_NOTIFICATIONS"]) {
      await this.shell(`pm grant ${APP} android.permission.${permission}`)
    }
    await this.shell(`dumpsys deviceidle whitelist +${APP}`)
    await this.switchBubble(true)
  }

  async adb(...args: string[]): Promise<string> {
    const adb = join(process.env.ANDROID_HOME ?? "", "platform-tools/adb")
    const running = Bun.spawn([adb, "-s", this.serial, ...args], { stderr: "pipe" })
    const [output, errors, code] = await Promise.all([
      new Response(running.stdout).text(),
      new Response(running.stderr).text(),
      running.exited,
    ])
    if (code !== 0) throw new Error(`adb ${args[0]} failed: ${errors || output}`)
    return output
  }

  /** Makes a port of this machine one of the phone's own. */
  async reach(port: number): Promise<void> {
    await this.adb("reverse", `tcp:${port}`, `tcp:${port}`)
  }

  shell(command: string): Promise<string> {
    return this.adb("shell", command)
  }

  /** The accessibility service, as the switch in Android's settings does it. */
  async switchBubble(on: boolean, listen = false): Promise<void> {
    const services = [on && SERVICE, listen && LISTENER].filter(Boolean).join(":")
    await this.shell(`settings put secure enabled_accessibility_services ${services || '""'}`)
    await this.shell(`settings put secure accessibility_enabled ${on ? 1 : 0}`)
  }

  tell(action: string, extras: Record<string, string> = {}): Promise<Inside> {
    return this.ask(action, extras)
  }

  private async ask<Answer>(action: string, extras: Record<string, string> = {}): Promise<Answer> {
    const words = Object.entries({ do: action, ...extras }).map(([key, value]) => `--es ${key} ${quote(value)}`)
    const receiver = `${APP}/${APP}.TestReceiver`
    const broadcast = `am broadcast --receiver-foreground -n ${receiver} -a ${APP}.TEST`
    const output = await this.shell(`${broadcast} ${words.join(" ")}`)
    const data = output.match(/data="(.*)"/s)?.[1]
    if (!data) throw new Error(`No answer from the app: ${output}`)
    return JSON.parse(data)
  }

  look(): Promise<Inside> {
    return this.tell("nothing")
  }

  async until(check: (inside: Inside) => boolean, what: string, withinMs = 10_000): Promise<Inside> {
    let last: unknown
    for (const deadline = Date.now() + withinMs; Date.now() < deadline; await Bun.sleep(50)) {
      const inside = await this.look()
      if (check(inside)) return inside
      last = inside
    }
    throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(last)}`)
  }

  /** The bubble glides to its place, also when the keyboard opens. A tap on the way there would miss it. */
  async whereRests(target: Target): Promise<[number, number]> {
    let last = ""
    const { targets } = await this.until(({ targets }) => {
      const before = last
      last = String(targets[target] ?? "")
      return !!last && last === before
    }, `a ${target} that doesn't move`)
    return targets[target]!
  }

  async tap(target: Target, times = 1): Promise<void> {
    const at = await this.whereRests(target)
    await this.shell(Array(times).fill(`input tap ${at.join(" ")}`).join(" & "))
  }

  async hold(target: Target): Promise<void> {
    const at = (await this.whereRests(target)).join(" ")
    await this.shell(`input swipe ${at} ${at} 1200`)
  }

  async drag(target: Target, dx: number, dy: number): Promise<void> {
    const [x, y] = await this.whereRests(target)
    await this.shell(`input swipe ${x} ${y} ${x + dx} ${y + dy} 500`)
  }

  async keyboardOpen(): Promise<boolean> {
    return (await this.shell("dumpsys input_method")).includes("mInputShown=true")
  }

  /** Another app that is still opening may cover it at first, for which `am start -W` waits forever. */
  async openApp(): Promise<void> {
    for (let i = 0; i < 20; i++) {
      await this.shell(`am start -n ${APP}/.MainActivity`)
      await Bun.sleep(1_000)
      if (await this.isInFront(APP)) return
    }
    throw new Error("The app didn't open")
  }

  /** Android's own page about it. */
  openAppInfo(): Promise<string> {
    return this.shell(`am start --activity-clear-task -a android.settings.APPLICATION_DETAILS_SETTINGS -d package:${APP}`)
  }

  goHome(): Promise<string> {
    return this.shell("input keyevent KEYCODE_HOME")
  }

  private async isInFront(app: string): Promise<boolean> {
    return (await this.shell("dumpsys activity activities | grep ResumedActivity || true")).includes(`${app}/`)
  }

  async untilInFront(app: string): Promise<void> {
    for (const deadline = Date.now() + 30_000; Date.now() < deadline; await Bun.sleep(200)) {
      if (await this.isInFront(app)) return
    }
    throw new Error(`${app} didn't open`)
  }

  /** Waits for something with this name on the screen. */
  async see(name: string | RegExp, withinMs = 20_000): Promise<Thing & { name: string }> {
    let last: Thing[] = []
    for (const deadline = Date.now() + withinMs; Date.now() < deadline; await Bun.sleep(200)) {
      last = await this.things()
      for (const thing of last) {
        const found = thing.names.find((one) => (typeof name === "string" ? one === name : name.test(one)))
        if (found) return { ...thing, name: found }
      }
    }
    throw new Error(`Timed out waiting for ${name}: ${JSON.stringify(last.flatMap(({ names }) => names))}`)
  }

  /** Where everything lies that the app itself shows, by its name. */
  async places(): Promise<Record<string, number[]>> {
    const shown = await this.ask<{ window?: string; text?: string; label?: string; at: number[] }[]>("tree")
    return Object.fromEntries(
      shown.flatMap(({ window, text, label, at }) => {
        const name = label ?? text
        // Its name has the time in it.
        return window === "Sooth" && name && !name.includes("last used") ? [[name, at]] : []
      }),
    )
  }

  /** Once it lies still: rows move out of the stone's way. */
  async press(name: string | RegExp): Promise<void> {
    let { at } = await this.see(name)
    for (let before = ""; before !== at.join(); { at } = await this.see(name)) before = at.join()
    await this.shell(`input tap ${at[0]} ${at[1]}`)
  }

  async pressLong(name: string): Promise<void> {
    const at = (await this.see(name)).at.join(" ")
    await this.shell(`input swipe ${at} ${at} 900`)
  }

  /** Where the cursor is, once there is one. Typed keys come so slowly on an emulator that Android drops some. */
  async paste(text: string): Promise<void> {
    for (const deadline = Date.now() + 10_000; !(await this.keyboardOpen()); await Bun.sleep(100)) {
      if (Date.now() > deadline) throw new Error("The keyboard didn't open")
    }
    await this.tell("copy", { text })
    await this.shell("input keyevent KEYCODE_PASTE")
  }

  /** Up, until it is on the screen, clear of the tabs at the bottom, and nothing moves any more. */
  async scrollTo(name: string | RegExp): Promise<void> {
    let last = ""
    for (let i = 0; i < 40; i++) {
      const tabs = await this.see("History", 300).catch(() => null)
      const seen = await this.see(name, 300).catch(() => null)
      const found = seen && (!tabs || seen.at[1] < tabs.at[1] - 200) ? seen : null
      const at = found ? found.at.join() : ""
      if (at && at === last) return
      last = at
      if (!found) await this.shell("input swipe 500 1100 500 700 600")
      await Bun.sleep(400)
    }
    throw new Error(`${name} isn't on the screen`)
  }

  async seeGo(name: RegExp): Promise<void> {
    for (const deadline = Date.now() + 10_000; Date.now() < deadline; await Bun.sleep(200)) {
      if (!(await this.things()).some(({ names }) => names.some((one) => name.test(one)))) return
    }
    throw new Error(`${name} is still there`)
  }

  /** The bubble sees everything that is on the screen. Without it uiautomator looks, which would switch it off. */
  private async things(): Promise<Thing[]> {
    const middle = ([left, top, right, bottom]: number[]): [number, number] => [
      Math.round((left! + right!) / 2),
      Math.round((top! + bottom!) / 2),
    ]
    const seen = await this.ask<{ text?: string; label?: string; at: number[] }[]>("tree")
    if (seen.length) return seen.map(({ text, label, at }) => ({ names: [text ?? "", label ?? ""], at: middle(at), box: at }))
    const file = "/data/local/tmp/screen.xml"
    const xml = await this.shell(`rm -f ${file}; uiautomator dump ${file} >/dev/null 2>&1; cat ${file} || true`)
    return Array.from(xml.matchAll(/<node [^>]*>/g), ([node]) => {
      const attribute = (name: string) => unescape(node.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? "")
      const box = attribute("bounds").match(/\d+/g)!.map(Number)
      return { names: [attribute("text"), attribute("content-desc")], at: middle(box), box }
    })
  }

  /** What the microphone hears from the next take on. Null for the real one. */
  async hear(audio: Uint8Array | null): Promise<void> {
    if (!audio) return void (await this.shell(`run-as ${APP} rm -f files/microphone.pcm`))
    const file = join(process.env.TMPDIR ?? "/tmp", `sooth-microphone-${process.pid}.pcm`)
    await Bun.write(file, audio)
    await this.adb("push", file, "/data/local/tmp/microphone.pcm")
    await Bun.file(file).delete()
    await this.shell(`cat /data/local/tmp/microphone.pcm | run-as ${APP} sh -c 'cat > files/microphone.pcm'`)
  }

  /** With a PIN, and the lock screen showing. */
  async lock(): Promise<void> {
    await this.shell(`locksettings set-pin ${PIN}`)
    await this.shell("input keyevent KEYCODE_SLEEP")
    await Bun.sleep(1_000)
    await this.shell("input keyevent KEYCODE_WAKEUP")
    await Bun.sleep(1_000)
    if (!(await this.isLocked())) throw new Error("The phone isn't locked")
  }

  async unlock(): Promise<void> {
    // The key to wake it does nothing while the screen is on its way to turning off.
    for (let i = 0; i < 4 && (await this.isLocked()); i++) {
      await this.shell("input keyevent KEYCODE_WAKEUP")
      await this.shell("wm dismiss-keyguard")
      await Bun.sleep(2_000)
      await this.shell(`input text ${PIN}`)
      await this.shell("input keyevent KEYCODE_ENTER")
      await Bun.sleep(1_500)
    }
    if (await this.isLocked()) throw new Error("The phone didn't unlock")
    await this.shell(`locksettings clear --old ${PIN}`)
  }

  async isLocked(): Promise<boolean> {
    return /mDreamingLockscreen=true|KeyguardShowing=true/.test(await this.shell("dumpsys window"))
  }

  /** Android stops the process when it takes the permission away. */
  async refuseNotifications(): Promise<void> {
    await this.shell(`pm revoke ${APP} android.permission.POST_NOTIFICATIONS`)
    await Bun.sleep(1_000)
    await this.until(({ state }) => state === "Rest", "the bubble to come back", 90_000)
  }

  async allowNotifications(): Promise<void> {
    await this.shell(`pm grant ${APP} android.permission.POST_NOTIFICATIONS`)
  }

  /** An hour of the played microphone passes in seconds. */
  async hurry(on: boolean): Promise<void> {
    await this.shell(`run-as ${APP} ${on ? "touch" : "rm -f"} files/hurry`)
  }

  /** The switch in the quick settings. */
  async microphoneAllowed(allowed: boolean): Promise<void> {
    await this.shell(`cmd sensor_privacy ${allowed ? "disable" : "enable"} 0 microphone`)
  }

  /** Another app, with a field that has the focus and `text` in it. */
  async openField(kind: "text" | "password" | "number" | "address" | "none", text = ""): Promise<void> {
    await this.adb("logcat", "-c")
    await this.shell(`am start -S -W -n ${FIELDS}/.FieldsActivity --es field ${kind} --es text ${quote(text)}`)
    if (kind === "none") return
    for (const deadline = Date.now() + 15_000; Date.now() < deadline; await Bun.sleep(100)) {
      const input = await this.shell("dumpsys input_method")
      if (/mInputShown=true/.test(input) && input.includes(`packageName=${FIELDS}`)) return void (await Bun.sleep(300))
    }
    throw new Error("The keyboard didn't open")
  }

  /** The field keeps the focus. */
  async closeKeyboard(): Promise<void> {
    await this.shell("input keyevent KEYCODE_BACK")
    // What stood on the keyboard moves down with it.
    await Bun.sleep(600)
  }

  /** What the field holds since something was last typed there, or null when nothing was. */
  async typed(): Promise<string | null> {
    const lines = (await this.adb("logcat", "-d", "-v", "raw", "-s", "SoothFields")).trim().split("\n")
    return lines.at(-1)!.match(/^\[(.*)\]$/)?.[1] ?? null
  }

  async pasted(): Promise<string | null> {
    await this.openField("text")
    await this.shell("input keyevent KEYCODE_PASTE")
    await Bun.sleep(500)
    return this.typed()
  }

  /** How much of the screen each window of the bubble takes, as Android has placed it. */
  async windows(): Promise<number[]> {
    const [, width, height] = (await this.shell("wm size")).match(/(\d+)x(\d+)/)!.map(Number)
    const windows = (await this.shell("dumpsys window windows")).split(/^ {2}Window #/m)
    return windows.filter((one) => /^\d+ Window\{\S+ \S+ Sooth/.test(one)).map((one) => {
      const [, left, top, right, bottom] = one.match(/ frame=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/)!.map(Number)
      return ((right! - left!) * (bottom! - top!)) / (width! * height!)
    })
  }

  network(on: boolean): Promise<string> {
    return this.shell(`cmd connectivity airplane-mode ${on ? "disable" : "enable"}`)
  }

  /** Until the screen has turned. While it does, a picture of the old one lies on top and Android drops every touch. */
  async rotate(landscape: boolean): Promise<void> {
    const turned = `dumpsys window displays | grep -q mCurrentRotation=ROTATION_${landscape ? 90 : 0}$`
    const turning = "{ dumpsys SurfaceFlinger --list; dumpsys input; } | grep -q RotationLayer"
    await this.shell(`cmd window user-rotation lock ${landscape ? 1 : 0}
      until ${turned}; do sleep 0.1; done
      while ${turning}; do sleep 0.1; done`)
  }

  /** How large someone has everything, and the text on top of that. Without them it is as it came. */
  async enlarge(dotsPerInch?: number, text = 1): Promise<void> {
    await this.shell(`wm density ${dotsPerInch ?? "reset"}; settings put system font_scale ${text}`)
  }

  /** As Android does it when it needs the memory. `am force-stop` would switch the service off for good. */
  async kill(): Promise<void> {
    const old = (await this.shell(`pidof ${APP}`)).trim()
    await this.shell(`run-as ${APP} kill -9 ${old}`)
    // A question that reaches it while it dies is never answered.
    await this.shell(`while [ "$(pidof ${APP})" = ${old} ]; do sleep 0.1; done; sleep 0.5`)
  }

  /** Whether it knows at its next start what it showed. */
  async keepsSeen(): Promise<boolean> {
    return !!(await this.shell(`run-as ${APP} ls files/seen 2>/dev/null || true`)).trim()
  }

  async recordingService(): Promise<boolean> {
    return (await this.shell(`dumpsys activity services ${APP}`)).includes("isForeground=true")
  }

  /** All that Android knows of this app's notifications. */
  async notificationRecords(): Promise<string[]> {
    const all = (await this.shell("dumpsys notification --noredact")).split("NotificationRecord(").slice(1)
    return all.filter((one) => one.includes(`pkg=${APP} `))
  }

  /** Their titles. */
  async notifications(): Promise<string[]> {
    return (await this.notificationRecords()).flatMap((one) => one.match(/android\.title=String \((.*)\)/)?.[1] ?? [])
  }

  takeFiles(): Promise<string> {
    return this.shell(`run-as ${APP} sh -c 'ls files/takes 2>/dev/null || true'`)
  }

  /** How much audio the takes that aren't saved yet have. */
  async recordedBytes(): Promise<number> {
    return Number(await this.shell(`run-as ${APP} sh -c 'cat files/takes/*/audio | wc -c'`))
  }

  /** The recordings that Android itself knows of, and that aren't silenced. */
  async microphones(): Promise<number> {
    const audio = await this.shell("dumpsys audio")
    return audio.split("\n").filter((line) => line.includes(`pack:${APP}`) && line.includes("silenced:false")).length
  }

  /** Everything logged on the phone, but for what the tests themselves have logged there. */
  async logs(): Promise<string> {
    const lines = (await this.adb("logcat", "-d")).split("\n")
    return lines.filter((line) => !/SoothFields|Broadcast completed/.test(line)).join("\n")
  }
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" }
const unescape = (xml: string) => xml.replace(/&\w+;/g, (entity) => ENTITIES[entity] ?? entity)

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`
