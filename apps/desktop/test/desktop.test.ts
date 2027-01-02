import { afterAll, afterEach, beforeAll, expect, onTestFinished, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Computer } from "./computer"
import { Api } from "@sooth/client"
import { LiveSettings } from "@sooth/client/live-settings"
import { accountKeys } from "@sooth/client/link-device"
import { TestGateway } from "../../gateway/test/test-gateway"
import { completion } from "../../server/test/harness"
import { AGAIN_MS } from "../src/main/press"
import { Desk } from "./desk"
import { until } from "./until"

const isMac = process.platform === "darwin"
/** Has a Mac that these tests may change: what is allowed on it, and its Applications folder. */
const { SOOTH_APP } = process.env
const hasOwnMac = isMac && !!process.env.CI && SOOTH_APP === "/Applications/Sooth.app"
/** By its number, as xdotool sometimes takes the F8 that needs alt as well. */
const CONTROL_F8 = isMac ? ["control", "f8"] : ["ctrl", "74"]
/** For the ones who make it: the folder that gets pictures of the screen. */
const { SHOTS } = process.env
async function shoot(name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  // What moves comes to rest.
  await Bun.sleep(400)
  await desk.screenshot(`${SHOTS}/${name}.png`)
}

setDefaultTimeout(60_000)
let desk: Desk
beforeAll(async () => {
  desk = await Desk.open()
}, 30_000)
afterAll(() => desk.close())
let tests = 0
afterEach(async () => {
  await shoot(`test-${++tests}`)
  await desk.letGoOfShortcut()
})

const takesOf = async ({ server }: Computer) => server.blobs().length
const typed = () => until(async () => (await desk.read()).endsWith("Zebra1."), "the text")

test("should write what someone says where their cursor is while they hold the shortcut", async () => {
  const computer = await Computer.ready()
  await desk.copy("what was copied")
  await desk.write("text", "So")
  await desk.page.keyboard.press("End")
  const tidied = Promise.withResolvers<void>()
  let texts = 0
  computer.server.openRouter.answer = async () => {
    const text = `Zebra${++texts}.`
    if (texts === 1) await tidied.promise
    return completion(text)
  }

  await desk.holdShortcut()
  await computer.hears()
  await shoot("recording")
  await desk.letGoOfShortcut()
  // And goes on right away. The texts still come in the order they were spoken, and not while keys are held.
  await desk.holdShortcut()
  await computer.hears()
  await desk.letGoOfShortcut()
  await until(() => texts === 2, "the second text")
  await desk.holdShortcut()
  await computer.hears()
  tidied.resolve()
  await Bun.sleep(2_000)
  expect(await desk.read()).toBe("So")
  await desk.letGoOfShortcut()
  // Without the spaces: nothing on X11 tells what is before the cursor, and an app on a slow Mac may not in time.
  await until(async () => (await desk.read()).replaceAll(" ", "") === "SoZebra1.Zebra2.Zebra3.", "the texts")
  expect(await desk.read()).toStartWith(isMac ? "So Zebra1." : "SoZebra1.")
  // Until then it can't be sure that the other app has all of it.
  await Bun.sleep(1_200)
  expect(await desk.pasted()).toBe("what was copied")

  const window = await computer.window()
  await window.see("Zebra3.")
  await shoot("takes")
})

test("should write a snippet and what was copied where someone says so, if they let Sooth paste that", async () => {
  const computer = await Computer.ready()
  const { server } = computer
  const window = await computer.window()
  await window.press("Words")
  await window.press("Add a snippet")
  await window.fill("When you say", "my address")
  await window.fill("Sooth writes", "ada@example.com")
  await window.press("Save")
  await window.see("ada@example.com")
  server.provider.writes = () => "zebra1 my address paste here"
  server.openRouter.answer = () => completion("I am ⟦my address⟧. ⟦paste here⟧ What is this?")
  await desk.copy("what was copied")
  const dictate = async (text: string) => {
    await desk.write("text")
    await desk.holdShortcut()
    await computer.hears()
    await desk.letGoOfShortcut()
    await until(async () => (await desk.read()) === text, text)
  }
  await dictate("I am ada@example.com. paste here What is this?")

  await window.press("Settings")
  await window.press("Paste what you’ve copied")
  await until(async () => (await computer.state()).prefs.pasteCopied, "the switch")
  await shoot("switches")
  // At once, while the other app may still get the text before from the clipboard.
  await dictate("I am ada@example.com.\nwhat was copied\nWhat is this?")
  await dictate("I am ada@example.com.\nwhat was copied\nWhat is this?")
  const requests = JSON.stringify(server.openRouter.requests)
  expect(requests).toContain("my address")
  expect(requests).not.toContain("ada@example.com")
  expect(requests).not.toContain("what was copied")
})

// Nothing on X11 tells what is in a field.
test.if(isMac)("should learn the names that someone corrects, until they undo it", async () => {
  const computer = await Computer.ready()
  const { openRouter } = computer.server
  openRouter.answer = () => completion("Post it in 3S and tell sore va.")
  const written = (user: string) => /<written>\n(.*)\n/.exec(user)![1]
  openRouter.lesson = (user) => `<meaning>A name.</meaning><word>${written(user)}</word>`
  await desk.write("text")
  await desk.holdShortcut()
  await computer.hears()
  await desk.letGoOfShortcut()
  await until(async () => (await desk.read()) === "Post it in 3S and tell sore va.", "the text")
  // Before that, it can't have seen what there was to correct.
  await Bun.sleep(1_000)
  // What they write around it is nobody's business.
  await desk.page.locator("#text").fill("Hello Bo. Post it in 3S and tell sore va. Bye now.")
  await Bun.sleep(3_000)
  expect(openRouter.requests.filter(({ user }) => user.includes("<heard>"))).toEqual([])
  await desk.page.locator("#text").fill("Hello Bo. Post it in Threa and tell Zorva. Bye now.")
  // In the order that the answers came.
  await computer.stone.see("“Threa”")
  await computer.stone.see("“Zorva”")
  await Bun.sleep(1_200)
  await shoot("learned")
  expect(openRouter.requests.some(({ user }) => user.includes("<heard>\n3S\n</heard>"))).toBe(true)
  const window = await computer.window()
  await window.press("Words")
  await window.see("Threa")
  await computer.click(desk, "#action")
  const shown = () => window.run(() => document.body.innerText)
  await until(async () => !/Threa|Zorva/.test(await shown()), "the words to go")
})

test("should leave the text on the clipboard for an app that is slow to take it", async () => {
  const computer = await Computer.ready()
  await desk.copy("what was copied")
  await desk.write("text")
  await desk.page.evaluate(() => {
    const busy = () => {
      const until = Date.now() + 500
      while (Date.now() < until);
    }
    document.addEventListener("paste", busy, { once: true })
  })
  await desk.holdShortcut()
  await computer.hears()
  await desk.letGoOfShortcut()
  await until(async () => !!(await desk.read()), "the text")
  expect(await desk.read()).toBe("Zebra1.")
})

// On X11 nothing tells what is selected. Not the first test: Chrome says what is in its fields only after it was asked.
test.if(isMac)("should replace or change the selected text, but not with an order that went wrong", async () => {
  const computer = await Computer.ready()
  const selectWord = async () => {
    await desk.write("text", "Hello brave world")
    await desk.page.locator("#text").evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(6, 11))
  }
  await selectWord()
  await desk.holdShortcut()
  await computer.hears()
  await desk.letGoOfShortcut()
  await until(async () => (await desk.read()) === "Hello Zebra1. world", "the text")

  computer.server.openRouter.change = "<changed>courageous</changed>"
  await selectWord()
  await desk.holdShortcut()
  await computer.hears()
  await desk.letGoOfShortcut()
  await until(async () => (await desk.read()) === "Hello courageous world", "the changed text")

  computer.server.openRouter.change = "Neither"
  await selectWord()
  await desk.holdShortcut()
  await computer.hears()
  await desk.letGoOfShortcut()
  await computer.stone.see("so it’s copied")
  expect(await desk.read()).toBe("Hello brave world")

  // Without the screen no order can be about it, and nothing of it goes to the server.
  const window = await computer.window()
  await window.press("Settings")
  await window.press("Read the screen")
  await until(async () => !(await computer.state()).prefs.readScreen, "the switch")
  const before = computer.server.openRouter.requests.length
  await selectWord()
  await desk.holdShortcut()
  await computer.hears()
  await desk.letGoOfShortcut()
  await until(async () => (await desk.read()) === "Hello Zebra1. world", "the text")
  const requests = computer.server.openRouter.requests.slice(before)
  expect(requests.map(({ user }) => user).join()).not.toContain("brave")
})

test("should go on without the keys after two taps, and throw away what one tap started", async () => {
  const computer = await Computer.ready()
  await desk.write("text")
  await desk.tapShortcut()
  await Bun.sleep(2 * AGAIN_MS)
  expect(await computer.stone.shows("#pebble")).toBe(true)

  await desk.tapShortcut(2)
  await computer.hears()
  // Longer than the second tap could take to come.
  await Bun.sleep(2 * AGAIN_MS)
  await desk.tapShortcut()
  await typed()

  // Part of a longer shortcut that belongs to another app.
  await desk.holdShortcut()
  await until(() => computer.stone.shows("#finish"), "#finish")
  await desk.keys("down", "a")
  await desk.keys("up", "a")
  await until(() => computer.stone.shows("#pebble"), "#pebble")
  await desk.letGoOfShortcut()
  await until(async () => (await takesOf(computer)) === 1, "the one take")
  expect(await desk.read()).toBe("Zebra1.")
})

test("should start, cancel and finish with clicks that leave the cursor where it is", async () => {
  const computer = await Computer.ready()
  await desk.write("text")
  await computer.click(desk, "#pebble")
  await computer.hears()
  await computer.click(desk, "#cancel")
  await until(() => computer.stone.shows("#pebble"), "#pebble")

  await computer.click(desk, "#pebble")
  await computer.hears()
  for (const size of ["full", "minimal", "small"]) {
    await computer.click(desk, "#size")
    await until(async () => (await computer.state()).prefs.size === size, size)
    await shoot(size)
  }
  await computer.click(desk, "#finish")
  await typed()
  expect(await desk.read()).toBe("Zebra1.")
  await until(async () => (await takesOf(computer)) === 1, "the one take")
})

test("should transcribe a take again in the window", async () => {
  const computer = await Computer.ready()
  await desk.write("text")
  await desk.holdShortcut()
  await computer.hears()
  await desk.letGoOfShortcut()
  await typed()
  const window = await computer.window()
  await window.see("Zebra1.")
  computer.server.openRouter.answer = () => completion("Zebra2.")
  await window.press("Transcribe again")
  await window.see("Use the new text")
  await shoot("again")
  await window.press("Use the new text")
  await until(() => window.shows('[aria-label="Transcribe again"]'), "the end of the choice")
  await window.see("Zebra2.")
})

test("should have someone's own models do it all once another device has connected them", async () => {
  const computer = await Computer.ready()
  const { server, user } = computer
  const gateway = new TestGateway()
  onTestFinished(() => gateway.close())
  gateway.models.hears = "zebra1"
  gateway.models.tidyUp = () => completion("Horse1.")
  const api = new Api(server.baseUrl, user.token)
  const { settings } = await LiveSettings.load(api, accountKeys(user.id, user.identity).pieces)
  const window = await computer.window()
  await window.press("Settings")
  await window.press("Run your own models")
  await computer.opensInBrowser(`${server.baseUrl}/own-models`)
  await settings.connectGateway(gateway.link())
  await window.see("Your own models")

  await desk.write("text")
  await desk.holdShortcut()
  await computer.hears()
  await desk.letGoOfShortcut()
  await until(async () => (await desk.read()) === "Horse1.", "the text")

  await window.press("History")
  await window.see("Horse1.")
  gateway.models.tidyUp = () => completion("Horse2.")
  await window.press("Transcribe again")
  await window.see("Use the new text")
  await window.see("Horse2.")

  await gateway.stop()
  await desk.write("text")
  await desk.holdShortcut()
  await computer.stone.see("Can’t reach Desk. Still recording.")
  await shoot("own-models-away")
  gateway.start()
  await computer.hears()
  await desk.letGoOfShortcut()
  await until(async () => (await desk.read()) === "Horse2.", "the text that waited")
  expect(server.provider.urls).toEqual([])
  expect(server.openRouter.requests).toEqual([])
})

test("should show the words as they will be typed as soon as someone pauses", async () => {
  const computer = await Computer.ready()
  computer.server.openRouter.answer = () => completion("One striped horse.")
  await desk.write("text")
  await desk.holdShortcut()
  await computer.stone.see("zebra1")
  computer.server.provider.hears = 0
  await computer.stone.see("One striped horse.")
  expect(await computer.stone.run(() => document.body.innerText)).not.toMatch(/zebra/i)
  await shoot("formatted")
  await desk.letGoOfShortcut()
  await until(async () => (await desk.read()).endsWith("One striped horse."), "the text")
})

test("should change its size under a pointer that stays where it is", async () => {
  const computer = await Computer.ready()
  const { x, y } = await computer.middleOf("#pebble")
  await desk.click(x, y)
  await computer.hears()
  for (const size of ["full", "minimal", "small"]) {
    await desk.click(x, y)
    await until(async () => (await computer.state()).prefs.size === size, size)
    expect(await computer.middleOf("#size")).toEqual({ x, y })
    if (isMac) expect(await desk.pointer()).toBe("hand")
    await shoot(`size-${size}`)
  }
  await computer.click(desk, "#cancel")
})

test("should stretch under the pointer at rest, with the settings and the next size beside its mouth", async () => {
  const computer = await Computer.ready()
  await (await computer.window()).close()
  const { x, y } = await computer.middleOf("#pebble")
  await desk.point(x, y)
  await until(() => computer.stone.shows("#rest.reached"), "the stone to stretch")
  await shoot("reached")
  const size = await computer.middleOf("#next-size")
  for (const next of ["full", "minimal", "small"] as const) {
    await desk.click(size.x, size.y)
    await until(() => computer.stone.shows(`#next-size[data-size="${next}"]`), next)
    // The card for a moment, as it will be.
    if (next !== "minimal") await computer.stone.see("as they will be typed.")
    expect(await computer.middleOf("#next-size")).toEqual(size)
    await shoot(`next-${next}`)
  }
  await computer.click(desk, "#settings")
  await (await computer.window()).see("This computer")
  await desk.point(x, y - 300)
  await until(() => computer.stone.shows("#rest:not(.reached)"), "the stone to be round again")
  await shoot("left-alone")
})

test("should stay small, with no sizes to choose from, while what listens shows no words", async () => {
  const computer = await Computer.ready()
  const { server, stone } = computer
  const user = computer.user
  const api = new Api(server.baseUrl, user.token)
  const { settings } = await LiveSettings.load(api, accountKeys(user.id, user.identity).pieces)
  await settings.change({ transcriptionModel: "deepgram/nova-3-prerecorded" })
  await until(() => stone.run(() => document.body.classList.contains("wordless")), "the model to change")
  await (await computer.window()).close()
  const { x, y } = await computer.middleOf("#pebble")
  await desk.point(x, y)
  await until(() => stone.shows("#rest.reached"), "the stone to stretch")
  expect(await stone.shows("#next-size")).toBe(false)
  await shoot("wordless-rest")
  await desk.click(x, y)
  await until(() => stone.shows("#finish"), "#finish")
  expect(await stone.shows("#size")).toBe(false)
  await desk.click(x, y)
  await shoot("wordless")
  await computer.click(desk, "#cancel")

  // The size that someone chose is still there for a model that shows them.
  await settings.change({ transcriptionModel: "deepgram/nova-3" })
  await until(() => stone.run(() => !document.body.classList.contains("wordless")), "the model to change back")
  await computer.click(desk, "#pebble")
  await stone.see("zebra1")
  expect(await stone.shows("#size")).toBe(true)
  await computer.click(desk, "#cancel")
})

test("should take a click while the keys of the shortcut are held, and leave the cursor where it is", async () => {
  const computer = await Computer.ready()
  await desk.write("text")
  await desk.holdShortcut()
  await computer.hears()
  for (const size of ["full", "minimal", "small"]) {
    await computer.click(desk, "#size")
    await until(async () => (await computer.state()).prefs.size === size, size)
  }
  await desk.letGoOfShortcut()
  await typed()

  await desk.holdShortcut()
  await computer.hears()
  await computer.click(desk, "#cancel")
  await until(() => computer.stone.shows("#pebble"), "the end")
  await desk.letGoOfShortcut()
})

test("should record with the microphone that someone chose, or say that it isn't connected", async () => {
  const computer = await Computer.ready()
  const { stone } = computer
  // What is plugged in, and which of it records.
  await stone.run(() => {
    const { mediaDevices } = navigator
    const [ask, list] = [mediaDevices.getUserMedia.bind(mediaDevices), mediaDevices.enumerateDevices.bind(mediaDevices)]
    mediaDevices.getUserMedia = async (wanted) => {
      const stream = await ask(wanted)
      document.body.dataset.records = stream.getAudioTracks()[0]!.label
      return stream
    }
    mediaDevices.enumerateDevices = async () =>
      (await list()).filter(({ label }) => label !== document.body.dataset.unplugged)
  })
  const records = () => stone.run(() => document.body.dataset.records)
  const plug = (unplugged: string) =>
    stone.run((unplugged) => {
      document.body.dataset.unplugged = unplugged
      navigator.mediaDevices.dispatchEvent(new Event("devicechange"))
    }, unplugged)
  const dictate = async (problem: string | null) => {
    await desk.write("text")
    await desk.holdShortcut()
    await computer.hears()
    if (problem) {
      await stone.see(problem)
      await shoot("missing")
      await computer.click(desk, "#problem .close")
      await until(async () => !(await stone.shows("#problem")), "the problem to close")
    } else expect(await stone.shows("#problem")).toBe(false)
    await desk.letGoOfShortcut()
    await typed()
  }

  await dictate(null)
  const { names } = (await computer.state()).microphones
  const other = names.find((name) => !name.includes("Default"))!
  const window = await computer.window()
  await window.press("Settings")
  await window.press("Microphone")
  await shoot("microphones")
  await window.choose(other)
  await until(async () => (await computer.state()).prefs.microphone === other, "the choice")
  await dictate(null)
  expect(await records()).toBe(other)

  await plug(other)
  await window.see("Not connected")
  await dictate(`${other} isn’t connected. Recording with the system’s microphone.`)
  expect(await records()).not.toBe(other)
  // They know by now.
  await dictate(null)
  await plug("")
  await dictate(null)
  expect(await records()).toBe(other)
})

test("should stay where someone drags it, also after a restart", async () => {
  const computer = await Computer.ready()
  const from = await computer.middleOf("#pebble")
  const to = { x: 300, y: from.y - 200 }
  await desk.drag(from, to)
  await until(async () => (await computer.state()).prefs.place, "its place")
  expect(await computer.middleOf("#pebble")).toEqual(to)
  await computer.quit()
  await computer.open()
  await until(() => computer.stone.shows("#pebble"), "#pebble")
  await until(async () => (await computer.middleOf("#pebble")).x === to.x, "its place")
  expect(await computer.middleOf("#pebble")).toEqual(to)
  // Near an edge the words go to the side that has room.
  await computer.click(desk, "#pebble")
  await computer.hears()
  await shoot("left")
  await computer.click(desk, "#cancel")
  await until(() => computer.stone.shows("#rest"), "the end")
  // At the edge itself there is room to stretch, so that what was under the pointer still is.
  await desk.drag(to, { x: 0, y: to.y })
  const edge = await computer.middleOf("#pebble")
  await desk.point(edge.x, edge.y)
  await until(() => computer.stone.shows("#rest.reached"), "the stone to stretch")
  expect(await computer.middleOf("#pebble")).toEqual(edge)
  await shoot("edge")
})

test("should copy the text and say so when there is nowhere to type it", async () => {
  const computer = await Computer.ready()
  await (await computer.window()).close()
  await desk.nowhere()
  await desk.holdShortcut()
  await computer.hears()
  await desk.letGoOfShortcut()
  await computer.stone.see("Couldn’t type it here, so it’s copied. It’s also in Sooth.")
  await shoot("notice")
  expect(await desk.pasted()).toBe("Zebra1.")
  await computer.click(desk, "#notice .close")
  await until(async () => !(await computer.stone.shows("#notice")), "the notice to close")
})

test.if(hasOwnMac)("should say that the Mac doesn't let it type, and notice when it does", async () => {
  const letType = async (allowed: boolean) => {
    const change = `UPDATE access SET auth_value = ${allowed ? 2 : 0}
      WHERE service = 'kTCCServiceAccessibility' AND client = 'build.seer.sooth'`
    await Bun.$`sudo sqlite3 "/Library/Application Support/com.apple.TCC/TCC.db" ${change}`
    await Bun.$`sudo pkill tccd`.nothrow()
  }
  onTestFinished(() => letType(true))
  await letType(false)
  const computer = await Computer.ready(false)
  await (await computer.window()).see("Without this, your shortcut does nothing")
  await shoot("not-allowed")
  await desk.write("text")
  await computer.click(desk, "#pebble")
  await computer.hears()
  await computer.click(desk, "#finish")
  await computer.stone.see("Your Mac doesn’t let Sooth type yet, so your text is copied.")
  await shoot("not-allowed-notice")
  expect(await desk.read()).toBe("")

  await letType(true)
  await until(async () => (await computer.state()).allowed.typing, "the permission", 20_000)
  await desk.write("text")
  await desk.holdShortcut()
  await computer.hears()
  await desk.letGoOfShortcut()
  await typed()
})

test("should record on without the server, and write the text when it is back", async () => {
  const computer = await Computer.ready()
  await desk.write("text")
  await desk.holdShortcut()
  await computer.hears()
  await computer.server.stop()
  await computer.stone.see("No connection. Still recording.")
  await shoot("offline")
  await desk.letGoOfShortcut()
  await computer.server.start()
  await typed()
  computer.forgive(/net::ERR_|WebSocket/)
})

test("should not quit before the server has what someone said", async () => {
  const computer = await Computer.ready()
  await desk.write("text")
  await desk.holdShortcut()
  await computer.hears()
  await computer.quit()
  expect(await takesOf(computer)).toBe(1)
  await computer.open()
})

test("should tell about a new version, and open the page that has it", async () => {
  const computer = await Computer.start("99.0.0")
  // There is nothing for a Mac to update itself with.
  computer.forgive(/^Getting the new version failed/)
  const window = await computer.window()
  await window.see("Get Sooth 99.0.0")
  await shoot("new-version")
  await window.press("Get Sooth 99.0.0")
  await computer.opensInBrowser(`${computer.server.baseUrl}/download`)
  expect((await computer.state()).prefs.toldVersion).toBe("99.0.0")
})

test("should ask for the key when the browser didn’t have it, and forget everything on signing out", async () => {
  const computer = await Computer.start()
  const user = await computer.server.createUser()
  const window = await computer.window()
  await shoot("sign-in")
  await computer.signIn(user, false)
  await window.fill("Recovery key", "AAAA-BBBB")
  await window.press("Unlock")
  await window.see("That isn’t the recovery key for owner@example.com.")
  await window.fill("Recovery key", user.recoveryKey)
  await window.press("Unlock")
  await window.see("What you say will show up here")
  await window.press("Settings")
  // Counting the words may have just begun.
  computer.forgive(/status of 401/)
  await window.press("Sign out")
  await window.see("Sign in")
  expect((await computer.state()).account).toBeNull()
  // Nothing to dictate with.
  await computer.click(desk, "#pebble")
  await Bun.sleep(300)
  expect(await computer.stone.shows("#finish")).toBe(false)
})

test("should listen to another shortcut when someone presses it in the settings", async () => {
  const computer = await Computer.ready()
  const window = await computer.window()
  await window.press("Settings")
  await shoot("rows")
  await window.press("Shortcut")
  await window.press("Change the shortcut")
  await window.see("Hold the keys you want, then let go.")
  await desk.keys("down", "Escape")
  await desk.keys("up", "Escape")
  await window.see("Change the shortcut")
  await window.press("Change the shortcut")
  // Whoever goes elsewhere has changed their mind, and can type there.
  await desk.write("text")
  await window.see("Change the shortcut")
  expect((await computer.state()).prefs.shortcut.key).toBeNull()

  await window.press("Change the shortcut")
  await window.see("Hold the keys you want, then let go.")
  await shoot("settings")
  await desk.keys("down", ...CONTROL_F8)
  await desk.keys("up", ...CONTROL_F8)
  await until(async () => (await computer.state()).prefs.shortcut.key?.name === "F8", "the shortcut")

  await desk.write("text")
  await desk.holdShortcut()
  await Bun.sleep(300)
  expect(await computer.stone.shows("#finish")).toBe(false)
  await desk.letGoOfShortcut()
  await desk.keys("down", ...CONTROL_F8)
  await computer.hears()
  await desk.keys("up", ...CONTROL_F8)
  await typed()
})

test.if(hasOwnMac)("should be installed by the script, over the one that is open", async () => {
  await Computer.ready()
  const before = (await Bun.$`pgrep -x Sooth`.text()).trim()
  const dir = mkdtempSync(join(tmpdir(), "sooth-install-"))
  onTestFinished(async () => {
    await Bun.$`pkill -TERM -x Sooth`.nothrow()
    await until(async () => (await Bun.$`pgrep -x Sooth`.nothrow().quiet()).exitCode !== 0, "Sooth to close", 20_000)
    rmSync(dir, { recursive: true, force: true })
  })
  await Bun.$`ditto ${SOOTH_APP} ${dir}/disk/Sooth.app`
  await Bun.$`hdiutil create -quiet -srcfolder ${dir}/disk ${dir}/sooth.dmg`
  // What is released is older than this.
  const curl = `#!/bin/sh\nwhile [ "$1" != -o ]; do shift; done\ncp "${dir}/sooth.dmg" "$2"\n`
  writeFileSync(join(dir, "curl"), curl, { mode: 0o755 })
  const script = join(import.meta.dir, "../../web/src/public/install.sh")
  const install = Bun.$`sh < ${Bun.file(script)}`.env({ ...process.env, PATH: `${dir}:${process.env.PATH}` })
  expect(await install.text()).toContain("Sooth is in your Applications folder")
  const after = await until(async () => (await Bun.$`pgrep -x Sooth`.nothrow().text()).trim(), "Sooth")
  expect(after).not.toBe(before)
  expect(await Bun.$`ls /Applications`.text()).not.toContain("Sooth.app.new")
})
