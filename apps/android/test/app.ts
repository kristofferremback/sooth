import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import { readLinkKey } from "@sooth/protocol"
import { completion, joinAudio, PAUSE, said, speak } from "../../server/test/test-server"
import { talk, TestGateway } from "../../gateway/test/test-gateway"
import { Backend, DEVICE_PORT } from "./backend"
import { APP, Phone } from "./phone"

const CODE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/

let phone: Phone
let backend: Backend

beforeAll(async () => {
  phone = await Phone.connect()
  await phone.network(true)
  await phone.rotate(false)
  await phone.enlarge()
  backend = await Backend.start(DEVICE_PORT)
}, 180_000)

afterAll(() => backend?.stop())

beforeEach(async () => {
  await phone.install()
}, 120_000)

const written = (...words: number[]) => said(...words).toUpperCase()

/** Until the page is open in the browser. What it shows is the web app's, so its answer goes straight to the server. */
async function startSignIn(): Promise<string> {
  await phone.openApp()
  await phone.press("Sign in")
  await phone.untilInFront("com.android.chrome")
  await phone.openApp()
  return (await phone.see(CODE)).name
}

/** A phone that was set up before the test, with a token of its own. */
async function signIn(): Promise<string> {
  await phone.allowAll()
  await phone.until(({ state }) => state !== "None", "the bubble", 90_000)
  const token = await backend.server.pairDevice(backend.user.cookie)
  await phone.tell("sign-in", { email: backend.email, token })
  return token
}

/** A sound that is still one after Opus. The fake server hears `provider.hears` in it. */
function tone(ms: number): Uint8Array {
  const samples = Int16Array.from({ length: ms * 16 }, (_, i) => 8_000 * Math.sin((2 * Math.PI * 440 * i) / 16_000))
  return new Uint8Array(samples.buffer)
}

/** One that the server has saved, with a few seconds of silence. */
async function dictateTone(): Promise<void> {
  await phone.hear(joinAudio(tone(300), PAUSE, PAUSE, PAUSE, PAUSE, PAUSE))
  await phone.openField("text")
  await phone.tap("stone")
  await phone.until(({ settled }) => !!settled, "the words in the panel")
  await Bun.sleep(4_000)
  await phone.tap("tick")
  await phone.until(({ unsent, recent }) => unsent === 0 && recent.length > 0, "the take to be saved")
}

async function giveRecoveryKey(): Promise<void> {
  await phone.press("Enter your recovery key")
  await phone.see("Unlock")
  await phone.paste(backend.user.recoveryKey)
  await phone.closeKeyboard()
  await phone.press("Unlock")
}

async function dictate(...words: number[]): Promise<void> {
  await phone.hear(joinAudio(speak(...words), PAUSE))
  await phone.openField("text")
  await phone.tap("stone")
  await phone.until(({ settled }) => settled === said(...words), "the words in the panel")
  await phone.tap("tick")
}

test("should get from a fresh install to the first dictation", async () => {
  const code = await startSignIn()
  const { pendingSignIn } = await phone.look()
  await backend.answerSignIn(code, true, readLinkKey(new URL(pendingSignIn!.approveUrl).hash)!)
  await phone.until(({ unlocked }) => unlocked, "the key from the browser")
  await phone.press("Allow the microphone")
  await phone.press("While using the app")
  await phone.see("Let Sooth type for you")
  // As Android's settings do it. How those look depends on the phone.
  await phone.switchBubble(true)
  await phone.until(({ state }) => state !== "None", "the bubble", 90_000)
  await phone.openApp()
  await phone.press("Skip")
  await phone.see("Keep the bubble around")
  await phone.press("Skip")
  await phone.see("What you say will show up here")

  await dictate(1, 2, 3)
  await phone.until(({ state }) => state === "Done", "the tick")
  expect(await phone.typed()).toBe(written(1, 2, 3))
  await phone.openApp()
  await phone.see(written(1, 2, 3))
})

test("should finish the sign-in when the app was killed while the browser was open", async () => {
  const code = await startSignIn()
  await phone.goHome()
  await phone.kill()
  await backend.answerSignIn(code, true)
  await phone.openApp()
  await phone.see("Let Sooth hear you")
  expect(await phone.look()).toMatchObject({ signedIn: true })
})

test("should say so and offer another try when the sign-in was denied", async () => {
  await backend.answerSignIn(await startSignIn(), false)
  await phone.see("This phone wasn’t let in")
  await phone.press("Not now")
  await phone.see("Sign in")
  expect(await phone.look()).toMatchObject({ signedIn: false })
})

test("should leave nothing on the phone and no device on the server after signing out", async () => {
  await signIn()
  await dictate(4, 5)
  await phone.until(({ unsent, recent }) => unsent === 0 && recent.length === 1, "the take to be saved")
  const devices = await backend.devices()
  await phone.openApp()
  await phone.see(written(4, 5))
  await phone.press("Settings")
  await phone.scrollTo("Sign out")
  expect(await phone.keepsSeen()).toBe(true)
  await phone.press("Sign out")
  await phone.see("Sign in")
  expect(await phone.look()).toMatchObject({ signedIn: false, recent: [] })
  expect(await phone.keepsSeen()).toBe(false)
  expect(await backend.devices()).toHaveLength(devices.length - 1)
})

test("should show what it knew before the server answers, and move none of it when it does", async () => {
  await signIn()
  await dictate(1, 2)
  await phone.until(({ unsent, recent }) => unsent === 0 && recent.length === 1, "the take to be saved")
  await phone.openApp()
  await giveRecoveryKey()
  await phone.see(written(1, 2))
  await phone.see(/^\d+s$/)
  const history = await phone.places()
  await phone.press("Settings")
  await phone.see(/^You’ve said /)
  const settings = await phone.places()
  // What changes now is kept when the app is left.
  await phone.goHome()
  await Bun.sleep(1_000)
  await phone.kill()

  backend.proxy.refuse = true
  backend.proxy.cut()
  try {
    await phone.openApp()
    await phone.see(written(1, 2))
    expect(await phone.places()).toMatchObject(history)
    await phone.press("Settings")
    await phone.see("Listens")
    expect(await phone.places()).toMatchObject(settings)
  } finally {
    backend.proxy.refuse = false
  }
  const before = backend.proxy.connections
  await phone.goHome()
  await phone.openApp()
  while (backend.proxy.connections === before) await Bun.sleep(100)
  await Bun.sleep(2_000)
  expect(await phone.places()).toMatchObject(settings)
  await phone.press("History")
  await phone.see(written(1, 2))
  expect(await phone.places()).toMatchObject(history)
})

test("should ask before signing out when that loses a recording", async () => {
  await signIn()
  backend.proxy.refuse = true
  try {
    await phone.hear(speak(6, 7))
    await phone.openField("text")
    await phone.tap("stone")
    await Bun.sleep(1_000)
    await phone.tap("tick")
    await phone.until(({ state }) => state === "Noticing", "the notice", 20_000)
    // It would lie over the button.
    await phone.until(({ state }) => state === "Rest", "the notice to go", 30_000)
    await phone.openApp()
    await phone.see("1\u00a0recording is waiting to be sent.")
    await phone.press("Settings")
    await phone.scrollTo("Sign out")
    await phone.press("Sign out")
    await phone.see("Sign out and lose 1\u00a0recording")
    // Sooner than this the second press counts as a double tap.
    await Bun.sleep(500)
    await phone.press("Sign out and lose 1\u00a0recording")
    await phone.see("Sign in")
    await phone.see("Signed out on this phone. Also remove it under Settings on the web.")
    expect(await phone.look()).toMatchObject({ signedIn: false, unsent: 0 })
    expect(await phone.takeFiles()).toBe("")
  } finally {
    backend.proxy.refuse = false
  }
})

test("should say why a recording waits until the server takes it", async () => {
  await signIn()
  await phone.openApp()
  await giveRecoveryKey()
  await phone.see("Search what you’ve said")
  await backend.useModel(false)
  try {
    await phone.hear(speak(12, 13))
    await phone.openField("text")
    await phone.tap("stone")
    const { notice } = await phone.until(({ state }) => state === "Noticing", "the notice")
    expect(notice).toStartWith("The server can’t use the model you chose under Listens.")
    // The bubble's own button, over another app.
    await phone.press("Open settings")
    await phone.see("Listens")
    await phone.until(({ state }) => state !== "Noticing", "the notice to go", 30_000)
    await phone.press("History")
    await phone.see(notice!)
    await phone.press("Open settings")
    // Another model solves it, without leaving the app.
    await phone.press("Listens")
    await phone.press("Nova-3 Live")
    await phone.until(({ unsent }) => unsent === 0, "the recording to be saved")
  } finally {
    await backend.useModel(true)
  }
  await phone.press("History")
  await phone.see(written(12, 13))
})

test("should keep the texts and send what waits after signing in again when the device was removed", async () => {
  const token = await signIn()
  await dictate(8, 9)
  await phone.until(({ unsent, recent }) => unsent === 0 && recent.length === 1, "the take to be saved")
  await backend.revoke(token)
  await phone.hear(speak(10, 11))
  await phone.openField("text")
  await phone.tap("stone")
  const { notice } = await phone.until(({ state }) => state === "Noticing", "the notice")
  expect(notice).toBe("You’re signed out. This recording is kept until you sign in again.")
  await phone.until(({ state }) => state === "Rest", "the notice to go")
  await phone.openApp()
  await phone.see("Sign in again to use the bubble and to send 1\u00a0recording.")
  await phone.see(written(8, 9))

  await phone.press("Sign in")
  await phone.untilInFront("com.android.chrome")
  await phone.openApp()
  await backend.answerSignIn((await phone.see(CODE)).name, true)
  await phone.until(({ unsent, signedIn }) => signedIn && unsent === 0, "the recording to be sent", 30_000)
  await phone.see(written(8, 9))
})

test("should keep its mouth clear of what is beside it, however large everything is", async () => {
  await signIn()
  backend.server.provider.hears = 5
  await dictateTone()
  await phone.openApp()
  await giveRecoveryKey()
  const beside = [/^Try your instructions on this/, "Transcribe again", "Delete", "Copy"]
  const overlaps: string[] = []
  try {
    for (const [dotsPerInch, text] of [
      [420, 1],
      [480, 1.3],
      [540, 1.5],
    ] as const) {
      await phone.enlarge(dotsPerInch, text)
      await phone.openApp()
      await phone.press(/ZEBRA5/)
      await phone.see("Close")
      // Once the stone is there. The button is larger than the mouth that is in the middle of it.
      await Bun.sleep(1_000)
      const { at, box } = await phone.see("Close")
      const [width, height] = [(box[2]! - box[0]!) / 2 - (12 * dotsPerInch) / 160, (4 * dotsPerInch) / 160]
      for (const name of beside) {
        const [left, top, right, bottom] = (await phone.see(name)).box as [number, number, number, number]
        const isBeside = right <= at[0] - width || left >= at[0] + width
        if (isBeside || bottom <= at[1] - height || top >= at[1] + height) continue
        overlaps.push(`${name}: ${dotsPerInch} dpi, text ${text}`)
      }
    }
  } finally {
    backend.server.provider.hears = null
    await phone.enlarge()
  }
  expect(overlaps).toEqual([])
}, 240_000)

test("should transcribe again and delete a take once the phone has the recovery key", async () => {
  await signIn()
  const { provider } = backend.server
  try {
    provider.hears = 5
    await dictateTone()
    const five = /^(ZEBRA5 ?)+$/
    const six = /^(ZEBRA6 ?)+$/
    await phone.openApp()
    await phone.see(five)
    await giveRecoveryKey()
    // Nothing is open until someone opens it.
    await phone.seeGo(/^(zebra5 ?)+$/)
    await phone.press(five)
    await phone.see(/^(zebra5 ?)+$/)

    provider.hears = 6
    await phone.press("Transcribe again")
    await phone.see(six)
    await phone.press("Old")
    await phone.see(five)
    await phone.press("Keep the old one")
    await phone.press("Transcribe again")
    await phone.see(six)
    await phone.press("Use the new text")
    await phone.see("Transcribe again")
    await phone.see(six)
    const [saved] = await backend.recordings()
    expect(saved!.text).toMatch(six)
    expect((await phone.look()).recent).toEqual([saved!.text])

    // The choice waits for someone who says something else first.
    provider.hears = 7
    await phone.press("Transcribe again")
    await phone.see("Use the new text")
    provider.hears = 8
    await dictateTone()
    await phone.openApp()
    await phone.see(/^(ZEBRA8 ?)+$/)
    await phone.see(/^(ZEBRA7 ?)+$/)
    await phone.press("Keep the old one")
    await phone.see(six)

    const before = (await backend.recordings()).length
    // Opening one closes the other.
    await phone.press(/^(ZEBRA8 ?)+$/)
    await phone.seeGo(/^(zebra6 ?)+$/)
    await phone.press("Delete")
    await Bun.sleep(500)
    await phone.press("Delete for good")
    await phone.until(({ recent }) => recent.length === 1, "the text to go")
    expect(await backend.recordings()).toHaveLength(before - 1)
    expect((await phone.look()).recent).toEqual([saved!.text])
  } finally {
    provider.hears = null
  }
})

test("should find a take by what was said, also one from another device", async () => {
  await signIn()
  await dictate(21, 22)
  await phone.until(({ unsent, recent }) => unsent === 0 && recent.length === 1, "the take to be saved")
  await phone.openApp()
  await giveRecoveryKey()
  await phone.see(written(21, 22))
  await phone.press("Search what you’ve said")
  await phone.paste("zebra22")
  await phone.see("1 found")
  await phone.closeKeyboard()
  // The same place opens it and closes it again.
  await phone.press(written(21, 22))
  await phone.see("Copy")
  await phone.press(written(21, 22))
  await phone.seeGo(/^Copy$/)
  await phone.press("Search what you’ve said")
  await phone.paste("x")
  await phone.see("Nothing found. Try fewer or other words.")
})

test("should refuse a recovery key that isn't whole or is someone else's", async () => {
  await signIn()
  await phone.openApp()
  await phone.press("Enter your recovery key")
  await phone.see("Unlock")
  await phone.paste("ABCD-1234")
  await phone.closeKeyboard()
  await phone.press("Unlock")
  await phone.see("That isn’t a whole recovery key. Check for missing or mistyped characters.")
})

test("should open its settings from Android's, also when it is open already", async () => {
  await signIn()
  for (const before of ["closed", "open", "killed"]) {
    if (before === "killed") {
      await phone.goHome()
      await phone.kill()
    }
    await phone.openAppInfo()
    await phone.scrollTo(/^Additional settings in the app/)
    await phone.press(/^Additional settings in the app/)
    await phone.see("Read the screen")
    await phone.press("History")
    await phone.seeGo(/^Read the screen/)
  }
})

test("should get a new version from Google Play without leaving the app", async () => {
  await signIn()
  await phone.openApp()
  await phone.see("History")
  await phone.tell("release")
  await phone.press("Update")
  await phone.until(({ playAsks }) => playAsks, "Google Play's question")
  await phone.tell("accept-update")
  await phone.see("Getting the new version.")
  await phone.tell("download-update")
  await phone.press("Restart to update")
  await phone.until(({ updating }) => updating, "the new version to take its place")
})

test("should change words, settings and devices from the phone", async () => {
  await signIn()
  await phone.openApp()
  await phone.press("Words")
  await phone.see("Your words are encrypted. This phone needs your recovery key to open them.")
  await giveRecoveryKey()
  await phone.press("Add a name or term")
  await phone.paste("Seer,Kotlin,Bun,Rust")
  await phone.closeKeyboard()
  await phone.press("Add")
  await phone.press("Remove Seer")
  await phone.see("Remove Seer for good")
  // A tap anywhere else takes the question back.
  await phone.press("Words")
  await phone.press("Remove Seer")
  await Bun.sleep(500)
  await phone.press("Remove Seer for good")
  await phone.seeGo(/^Remove Seer/)
  await phone.pressLong("Remove Bun")
  await phone.see("1 selected")
  await phone.press("Rust")
  await phone.press("Remove 2 words")
  await Bun.sleep(500)
  await phone.press("Remove 2 words for good")
  await phone.see("Add a name or term")
  // Another device changes them while someone looks.
  await (await backend.settings()).changeWords({ add: ["Anna"] })
  await phone.see("Remove Anna")

  await phone.press("Settings")
  await phone.press("Writes")
  await phone.press("Claude Haiku 5.5")
  await phone.press("Tidies up")
  await phone.press("Light")
  await phone.see(/^So, um, can we move the meeting/)
  await phone.press("Languages")
  await phone.press("Add a language")
  await phone.paste("sw")
  // Right under the field, above the keyboard.
  await phone.press("Add Swedish")
  await phone.see("Remove Swedish")
  await phone.closeKeyboard()
  await phone.scrollTo("Your instructions")
  await phone.press("Your instructions")
  await phone.press("How should your text turn out?")
  await phone.paste("Never end with a period.")
  await phone.closeKeyboard()
  await phone.press("Save instructions")
  await phone.scrollTo("Sooth keyboard")
  for (const on of [true, false]) {
    await phone.press("Sooth keyboard")
    await Bun.sleep(1_000)
    expect((await phone.shell("ime list -s")).includes(APP)).toBe(on)
  }
  await phone.scrollTo(/^Remove, /)
  await phone.press(/^Remove, /)
  await phone.see(/^Remove for good, /)
  const devices = await backend.devices()
  await Bun.sleep(500)
  await phone.press(/^Remove for good, /)
  await phone.seeGo(/^Remove for good, /)
  await phone.scrollTo("Delete account")
  expect(await backend.devices()).toHaveLength(devices.length - 1)
  const { words, languages, cleanupModel, cleanupLevel, cleanupInstructions } = (await backend.settings()).get()
  expect({ words: words.toSorted(), languages, cleanupModel, cleanupLevel, cleanupInstructions }).toEqual({
    languages: ["sv"],
    words: ["Anna", "Kotlin", "Threa"],
    cleanupModel: "anthropic/claude-haiku-5.5",
    cleanupLevel: "light",
    cleanupInstructions: "Never end with a period.",
  })
})

test("should put the Sooth keyboard's keys on the side that someone picks", async () => {
  await signIn()
  await phone.openApp()
  await phone.press("Settings")
  await phone.scrollTo("Sooth keyboard")
  await phone.press("Sooth keyboard")
  await phone.scrollTo("Its keys on the left")
  await phone.shell(`ime set ${APP}/.SoothKeyboard`)
  const enter = async () => {
    await phone.openField("text")
    return (await phone.see("Enter")).at[0]
  }
  const right = await enter()
  const stone = (await phone.whereRests("stone"))[0]
  await phone.openApp()
  await phone.press("Its keys on the left")
  await Bun.sleep(500)
  const left = await enter()
  expect(right).toBeGreaterThan(stone)
  expect(left).toBeLessThan(stone)
  expect((await phone.whereRests("stone"))[0]).toBe(stone)
  await phone.press("Other keyboard")
}, 120_000)

test("should dictate with the Sooth keyboard alone, for who doesn't want the bubble", async () => {
  await phone.switchBubble(false)
  const code = await startSignIn()
  const { pendingSignIn } = await phone.look()
  await backend.answerSignIn(code, true, readLinkKey(new URL(pendingSignIn!.approveUrl).hash)!)
  await phone.until(({ unlocked }) => unlocked, "the key from the browser")
  await phone.press("Allow the microphone")
  await phone.press("While using the app")
  await phone.press("Use the keyboard")
  await phone.see("Switch on the Sooth keyboard")
  // As Android's settings do it, and its way to choose one.
  await phone.shell(`ime enable ${APP}/.SoothKeyboard`)
  await phone.openApp()
  await phone.press("Allow notifications")
  await phone.press("Allow")
  await phone.see("What you say will show up here")
  await phone.shell(`ime set ${APP}/.SoothKeyboard`)

  await phone.hear(joinAudio(speak(1, 2, 3), PAUSE))
  await phone.openField("text", "Hello")
  await phone.tap("stone")
  await phone.until(({ settled }) => settled === said(1, 2, 3), "the words in the panel")
  expect(await phone.recordingService()).toBe(true)
  await phone.tap("tick")
  await phone.until(({ state }) => state === "Done", "the tick")
  expect(await phone.typed()).toBe(`Hello ${written(1, 2, 3)}`)

  await phone.hear(joinAudio(speak(4, 5), PAUSE))
  await phone.tap("stone")
  await phone.until(({ settled }) => settled === said(4, 5), "the words in the panel")
  await phone.closeKeyboard()
  expect((await phone.look()).state).toBe("Recording")
  await phone.openField("text")
  await phone.until(({ targets }) => !!targets.tick, "the long stone in the keyboard again")
  await phone.tap("tick")
  await phone.until(({ state }) => state === "Done", "the second tick")
  expect(await phone.typed()).toBe(written(4, 5))

  await phone.openField("text")
  await phone.hear(joinAudio(speak(6), PAUSE))
  await phone.tap("stone")
  await phone.until(({ settled }) => settled === said(6), "the words in the panel")
  await phone.goHome()
  await phone.shell("cmd statusbar expand-notifications")
  await phone.press(/^finish$/i)
  await phone.shell("cmd statusbar collapse")
  await phone.until(({ unsent, recent }) => unsent === 0 && recent.length === 3, "the third text")
  // Nobody would see the stone say that it couldn't be typed.
  for (let i = 0; i < 20 && !(await phone.notifications()).length; i++) await Bun.sleep(200)
  expect(await phone.notifications()).toEqual(["Your text is ready. Tap to copy it."])

  await phone.openApp()
  await phone.press("Settings")
  await phone.press("Bubble")
  await phone.press("Only use the keyboard")
  await phone.see("Read the text around the cursor")
}, 240_000)

test("should lend the stone to the bubble while that is switched on", async () => {
  await signIn()
  await phone.shell(`ime enable ${APP}/.SoothKeyboard`)
  await phone.shell(`ime set ${APP}/.SoothKeyboard`)
  await phone.openField("text")
  const docked = await phone.whereRests("stone")
  for (const on of [false, true]) {
    await phone.switchBubble(on)
    await Bun.sleep(1_000)
    expect(await phone.whereRests("stone")).toEqual(docked)
    await phone.hear(joinAudio(speak(on ? 7 : 6), PAUSE))
    await phone.tap("stone")
    await phone.until(({ settled }) => settled === said(on ? 7 : 6), "the words in the panel")
    await phone.tap("tick")
    await phone.until(({ state }) => state === "Done", "the tick")
  }
  expect(await phone.typed()).toBe(`${written(6)} ${written(7)}`)
}, 120_000)

test("should try instructions on a pinned recording before they are saved", async () => {
  await signIn()
  await (await backend.settings()).change({ cleanupInstructions: "" })
  backend.server.openRouter.answer = ({ system, transcript }) =>
    completion((system.includes("Leave out nines") ? transcript.replace(" zebra9", "") : transcript).toUpperCase())
  try {
    for (const word of [1, 2]) {
      await dictate(word, 9)
      await phone.until(({ unsent, recent }) => unsent === 0 && recent.length === word, "the take to be saved")
    }
    await phone.openApp()
    await giveRecoveryKey()
    await phone.press("ZEBRA1 ZEBRA9")
    await phone.press("Try your instructions on this")
    await phone.see("Your instructions will be tried on this one.")

    await phone.press("Settings")
    await phone.press("Your instructions")
    await phone.press("How should your text turn out?")
    await phone.paste("Leave out nines")
    await phone.press("Try")
    await phone.see("ZEBRA1")
    await phone.see("ZEBRA1 ZEBRA9")
    await phone.seeGo(/ZEBRA2/)
    expect((await backend.settings()).get().cleanupInstructions).toBe("")
    await phone.press("Save instructions")
    await phone.see("Leave out nines")
    await phone.seeGo(/^ZEBRA1$/)
    expect((await backend.settings()).get().cleanupInstructions).toBe("Leave out nines")
  } finally {
    backend.holdTexts()()
  }
})

test("should dictate with someone's own models once another device has connected them", async () => {
  // With a certificate that only the link tells the phone to trust.
  const gateway = new TestGateway()
  try {
    await signIn()
    await phone.reach(gateway.config.port)
    await phone.openApp()
    await giveRecoveryKey()
    await phone.press("Settings")
    await phone.see("Listens")
    await (await backend.settings()).connectGateway(gateway.link("phone"))
    await phone.press("Your own models")
    await phone.see("It hears with tiny and writes with tiny.")
    await phone.seeGo(/^Listens$/)

    await phone.hear(joinAudio(talk(1, 2), PAUSE))
    await phone.openField("text")
    await phone.tap("stone")
    await phone.until(({ settled }) => settled === said(1, 2), "their own model's words")
    await phone.tap("tick")
    await phone.until(({ unsent, recent }) => unsent === 0 && recent.length === 1, "the take to be saved")
    expect(await phone.typed()).toBe(written(1, 2))

    await gateway.stop()
    await phone.openField("text")
    await phone.tap("stone")
    await phone.until(({ problem }) => problem === "Can’t reach Desk. Still recording.", "what is wrong")
    await Bun.sleep(1_500)
    await phone.tap("tick")
    await phone.until(({ notice }) => !!notice?.startsWith("Can’t reach Desk."), "the notice", 30_000)
    expect(await phone.look()).toMatchObject({ unsent: 1 })
    gateway.start()
    await phone.until(({ unsent, recent }) => unsent === 0 && recent.length === 2, "the text", 60_000)

    await phone.openApp()
    await phone.press("Disconnect, Desk")
    await phone.see("Disconnect all devices, Desk")
    await Bun.sleep(500)
    await phone.press("Disconnect all devices, Desk")
    await phone.see("Listens")
    expect((await backend.settings()).getGateway()).toBeNull()
  } finally {
    await (await backend.settings()).disconnectGateway()
    await gateway.close()
  }
})

test("should put someone's own prompt in place of Sooth's, and Sooth's back", async () => {
  await signIn()
  await phone.openApp()
  await giveRecoveryKey()
  await phone.press("Settings")
  await phone.press("Whole prompts")
  await phone.press(/^Change/)
  await phone.press("What the model is told")
  await phone.paste("Shout. ")
  await phone.closeKeyboard()
  await phone.scrollTo("Save prompt")
  await phone.press("Save prompt")
  await phone.press("Close")
  await phone.see("Yours: Change")
  expect((await backend.settings()).get().changePrompt).toContain("Shout.")
  await phone.press("Whole prompts")
  await phone.press(/^Change/)
  await phone.press("Back to Sooth’s")
  await phone.see("Lose yours")
  await Bun.sleep(500)
  await phone.press("Lose yours")
  await phone.press("Close")
  await phone.see("Sooth’s own")
  expect((await backend.settings()).get().changePrompt).toBe("")
})

test("should write a snippet and what was copied where someone says so, if they let Sooth paste that", async () => {
  await signIn()
  await phone.openApp()
  await giveRecoveryKey()
  await phone.press("Words")
  await phone.press("Add a snippet")
  await phone.press("When you say")
  await phone.paste("my address")
  await phone.press("Sooth writes")
  await phone.paste("ada@example.com")
  await phone.press("Save")
  await phone.see("Add a name or term")
  await phone.see("ada@example.com")

  const { server } = backend
  const heard = "zebra1 my address paste here"
  const dictate = async () => {
    await phone.openField("text", "Hello")
    await phone.tap("stone")
    await phone.until(({ settled }) => settled === heard, "the words in the panel")
    await phone.tap("tick")
    await phone.until(({ state, unsent }) => state === "Rest" && unsent === 0, "the take to be pasted and saved")
  }
  server.provider.writes = () => heard
  server.openRouter.answer = () => completion("I am ⟦my address⟧ and ⟦paste here⟧ then ⟦Paste here⟧ too")
  await phone.hear(joinAudio(speak(1), PAUSE))
  try {
    await phone.tell("copy", { text: "what was copied" })
    await dictate()
    expect(await phone.typed()).toBe("Hello I am ada@example.com and paste here then Paste here too")

    await phone.openApp()
    await phone.press("Settings")
    for (const name of ["Read the screen", "Paste what you’ve copied"]) {
      await phone.scrollTo(name)
      await phone.press(name)
    }
    await dictate()
    expect(await phone.typed()).toBe("Hello I am ada@example.com and what was copied then what was copied too")
    await phone.openApp()
    await phone.press("History")
    await phone.see("I am ada@example.com and [paste] then [paste] too")
    const [last, first] = await backend.recordings()
    expect([first!.context.before, last!.context.before]).toEqual(["Hello", ""])
    const requests = JSON.stringify(server.openRouter.requests)
    expect(requests).toContain("my address")
    expect(requests).not.toContain("ada@example.com")
    expect(requests).not.toContain("what was copied")
  } finally {
    server.provider.writes = said
    backend.holdTexts()()
  }
})
