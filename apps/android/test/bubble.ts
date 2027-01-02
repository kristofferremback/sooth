import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import { completion, joinAudio, PAUSE, said, speak } from "../../server/test/test-server"
import { Backend, DEVICE_PORT } from "./backend"
import { APP, type Inside, Phone } from "./phone"

const COPIED = "Couldn’t type it here, so it’s copied. It’s also in Sooth."

const NOT_TYPED = "Your text couldn’t be typed. It’s in Sooth."
const READY = "Your text is ready. Tap to copy it."

let phone: Phone
let backend: Backend

beforeAll(async () => {
  phone = await Phone.connect()
  await phone.install()
  await phone.allowAll()
  backend = await Backend.start(DEVICE_PORT)
}, 180_000)

afterAll(() => backend?.stop())

beforeEach(async () => {
  await phone.network(true)
  await phone.rotate(false)
  await phone.until(({ state }) => state !== "None", "the bubble", 90_000)
  await phone.tell("sign-out")
  await phone.tell("sign-in", { email: backend.email, token: backend.user.token })
  // Without the key it can't tell whether words come while someone talks, and shows none.
  await phone.tell("unlock", { user: backend.user.id, key: backend.user.recoveryKey })
  await phone.until(({ state }) => state === "Rest", "a bubble at rest")
}, 120_000)

const written = (...words: number[]) => said(...words).toUpperCase()
const spoken = (...words: number[]) => joinAudio(speak(...words), PAUSE)

/** Speaks all of it, and leaves the finishing to the test. */
async function record(...words: number[]): Promise<void> {
  await phone.hear(spoken(...words))
  await phone.tap("stone")
  await phone.until(({ settled }) => settled === said(...words), "the words in the panel")
}

const recording = async (...words: number[]) =>
  (await backend.recordings()).find(({ raw }) => raw === said(...words))

async function untilSaved(...words: number[]) {
  await phone.until(({ unsent }) => unsent === 0, "the take to be saved", 30_000)
  const found = await recording(...words)
  if (!found) throw new Error("The server doesn't have the recording")
  return found
}

test("should type into another app when the app itself was never opened", async () => {
  await phone.openField("text", "Hello")
  await record(1, 2, 3)
  expect(await phone.recordingService()).toBe(true)
  expect(await phone.notifications()).toEqual(["Sooth is recording"])
  await phone.tap("tick")
  await phone.until(({ state }) => state === "Done", "the tick")
  expect(await phone.typed()).toBe(`Hello ${written(1, 2, 3)}`)
  await untilSaved(1, 2, 3)
  const { recent } = await phone.until(({ state }) => state === "Rest", "rest")
  expect(recent).toEqual([written(1, 2, 3)])
  expect(await phone.recordingService()).toBe(false)
  expect(await phone.notifications()).toEqual([])
  expect(await phone.takeFiles()).toBe("")
})

test("should be there at rest only while a field for words is in use and the keyboard is open", async () => {
  const gone = () => phone.until(({ targets }) => !targets.stone, "the bubble to go")
  const there = () => phone.until(({ targets }) => !!targets.stone, "the bubble")
  await phone.openField("text")
  await there()
  await phone.closeKeyboard()
  await gone()
  for (const kind of ["password", "number", "address"] as const) {
    await phone.openField("text")
    await there()
    await phone.openField(kind)
    await gone()
  }
  await phone.openField("text")
  await there()
  await phone.goHome()
  await gone()
})

test("should stay for the take when the keyboard is closed while recording", async () => {
  await phone.openField("text")
  await record(36)
  await phone.closeKeyboard()
  await Bun.sleep(1_000)
  await phone.tap("tick")
  await phone.until(({ state }) => state === "Done", "the tick")
  expect(await phone.typed()).toBe(written(36))
  await phone.until(({ state, targets }) => state === "Rest" && !targets.stone, "the bubble to go")
})

test("should show more or less when the mouth or the words are tapped, and remember it for the next take", async () => {
  await phone.tell("size", { size: "MINIMAL" })
  await phone.openField("text")
  await record(37, 38)
  await phone.press("Show words")
  await phone.until(({ size }) => size === "SMALL", "the line")
  await phone.tap("words")
  await phone.until(({ size }) => size === "FULL", "everything")
  await phone.see(written(37, 38))
  await phone.tap("tick")
  await phone.until(({ state }) => state === "Done", "the tick")
  expect(await phone.typed()).toBe(written(37, 38))

  await phone.until(({ state }) => state === "Rest", "rest")
  await record(39)
  await phone.see(written(39))
  await phone.press("Hide words")
  await phone.until(({ size, targets }) => size === "MINIMAL" && !targets.words, "the stone alone")
  await phone.tap("cross")
  await phone.tell("size", { size: "SMALL" })
})

test("should stay small while what listens shows no words, whatever size was chosen", async () => {
  const settings = await backend.settings()
  await settings.change({ transcriptionModel: "deepgram/nova-3-prerecorded" })
  try {
    await phone.openField("text")
    await phone.hear(speak(44))
    await phone.tap("stone")
    await phone.until(({ state, targets }) => state === "Recording" && !targets.words, "the stone alone", 20_000)
    await phone.tap("mouth")
    await Bun.sleep(1_000)
    const { size, targets } = await phone.look()
    expect([size, targets.words]).toEqual(["SMALL", undefined])
    await phone.tap("cross")
    await phone.until(({ state }) => state === "Rest", "rest")
  } finally {
    await backend.useModel(true)
  }
  await record(45)
  await phone.until(({ targets }) => !!targets.words, "the words to come back")
  await phone.tap("cross")
})

test("should only start a take when the bubble is tapped twice in a row", async () => {
  await phone.openField("text")
  await phone.hear(spoken(40))
  await phone.tap("stone", 2)
  await phone.until(({ settled }) => settled === said(40), "the words in the panel")
  expect((await phone.look()).size).toBe("SMALL")
  await phone.tap("cross")
})

test("should go to the other side with the finger and leave the rest of the screen to the app", async () => {
  await phone.openField("text")
  await record(41)
  const { tick } = (await phone.look()).targets
  await phone.drag("mouth", -600, -150)
  const { targets } = await phone.until(({ targets }) => targets.tick![0] < tick![0] - 400, "it on the left")
  expect(targets.cross![0]).toBeLessThan(targets.tick![0])
  expect(targets.tick![1]).toBeWithin(tick![1] - 200, tick![1] - 100)
  await phone.closeKeyboard()
  await Bun.sleep(500)
  expect(await phone.keyboardOpen()).toBe(false)
  await phone.shell("input tap 500 450")
  await Bun.sleep(1_000)
  expect(await phone.keyboardOpen()).toBe(true)
  await phone.drag("mouth", 600, 150)
  await phone.tap("tick")
  await phone.until(({ state }) => state === "Done", "the tick")
  expect(await phone.typed()).toBe(written(41))
})

// OxygenOS switches the service off two seconds after it has a window over nearly the whole screen.
test("should never have a window that covers most of the screen", async () => {
  await phone.openField("text")
  await phone.tell("size", { size: "FULL" })
  await record(42)
  const windows = await phone.windows()
  await phone.tell("size", { size: "SMALL" })
  await phone.tap("cross")
  expect(windows).toHaveLength(2)
  expect(Math.max(...windows)).toBeLessThan(0.6)
})

test("should go to the nearer edge when the round stone is let go", async () => {
  await phone.openField("text")
  const [x, y] = await phone.whereRests("stone")
  await phone.drag("stone", -700, -100)
  const left = await phone.until(({ targets }) => targets.stone![0] < 150, "it at the left edge")
  await phone.drag("stone", 700, 100)
  await phone.until(({ targets }) => targets.stone![0] === x, "it at the right edge")
  expect(left.targets.stone![1]).toBeWithin(y - 150, y - 50)
})

test("should stay at the top of the screen, where it was put, while someone talks", async () => {
  await phone.tell("spot", { height: "0" })
  await phone.openField("text")
  const [, top] = await phone.whereRests("stone")
  await phone.tell("size", { size: "FULL" })
  await record(44, 45)
  expect(top).toBeLessThan(250)
  expect((await phone.whereRests("tick"))[1]).toBe(top)
  await phone.tap("cross")
  await phone.until(({ state }) => state === "Rest", "rest")
  expect((await phone.whereRests("stone"))[1]).toBe(top)
  await phone.tell("size", { size: "SMALL" })
  await phone.tell("spot", { height: "0.45" })
})

test("should open the app from the menu when the bubble is held", async () => {
  await phone.openField("text")
  await phone.hear(spoken(43))
  await phone.hold("stone")
  await phone.see("Open Sooth")
  await phone.tap("stone")
  await phone.until(({ settled }) => settled === said(43), "a take in spite of the open menu")
  await phone.tap("cross")
  await phone.hold("stone")
  await phone.press("Open Sooth")
  await phone.untilInFront(APP)
  expect((await phone.look()).unsent).toBe(0)
  await phone.openField("text")
  await phone.hold("stone")
  await phone.see("Open Sooth")
  await phone.goHome()
  // Sooner than it would by itself.
  await phone.until(({ state }) => state === "Rest", "the menu to go with the field", 3_000)
})

test("should lie in the Sooth keyboard while that is open, and type from there", async () => {
  await phone.shell(`ime enable ${APP}/.SoothKeyboard`)
  await phone.openField("text")
  const y = (await phone.whereRests("stone"))[1]
  await phone.hold("stone")
  await phone.press("Sooth keyboard")
  await phone.see("Other keyboard")
  const docked = await phone.whereRests("stone")
  const enter = (await phone.see("Enter")).at
  expect(docked[1]).toBe(enter[1])
  expect(enter[0]).toBe((await phone.see("Delete")).at[0])
  await phone.drag("stone", -400, -300)
  expect(await phone.whereRests("stone")).toEqual(docked)
  await record(46, 47)
  expect(await phone.whereRests("mouth")).toEqual(docked)
  expect((await phone.whereRests("words"))[1]).toBeLessThan(docked[1])
  await phone.tap("tick")
  await phone.until(({ state }) => state === "Rest", "rest")
  expect(await phone.typed()).toBe(written(46, 47))
  await phone.press("Delete")
  await Bun.sleep(500)
  expect(await phone.typed()).toBe(written(46, 47).slice(0, -1))
  await phone.press("Space")
  await Bun.sleep(500)
  expect(await phone.typed()).toBe(`${written(46, 47).slice(0, -1)} `)
  await record(48)
  await phone.press("Back")
  await phone.until(({ targets }) => targets.tick?.[1] === y, "the stone on its own again")
  await phone.tap("cross")
  await phone.openField("text")
  await phone.press("Other keyboard")
  await phone.until(({ targets }) => targets.stone?.[1] === y, "the stone back in its place")
  await phone.shell(`ime disable ${APP}/.SoothKeyboard`)
})

test("should move into the Sooth keyboard in the middle of a recording, from the menu", async () => {
  // Or it closes before an emulator has found what is in it.
  await phone.shell("settings put secure accessibility_interactive_ui_timeout_ms 30000")
  await phone.shell(`ime enable ${APP}/.SoothKeyboard`)
  await phone.openField("text")
  await record(46, 47)
  const beside = (await phone.whereRests("tick"))[1]
  await phone.hold("mouth")
  await phone.see("Open Sooth")
  await phone.tap("mouth")
  await phone.hold("tick")
  await phone.press("Sooth keyboard")
  await phone.see("Other keyboard")
  expect((await phone.whereRests("tick"))[1]).toBeGreaterThan(beside)
  expect((await phone.look()).settled).toBe(said(46, 47))
  await phone.hold("mouth")
  await phone.press("Other keyboard")
  await phone.until(({ targets }) => targets.tick?.[1] === beside, "the stone on its own again")
  await phone.tap("tick")
  await phone.until(({ state }) => state === "Rest", "rest")
  expect(await phone.typed()).toBe(written(46, 47))
  await phone.shell(`ime disable ${APP}/.SoothKeyboard`)
  await phone.shell("settings delete secure accessibility_interactive_ui_timeout_ms")
})

test("should copy the text and say so when no field has the focus any more", async () => {
  await phone.openField("text")
  await record(4, 5)
  await phone.openField("none")
  await phone.tap("tick")
  const { notice } = await phone.until(({ state }) => state === "Noticing", "the notice")
  expect(notice).toBe(COPIED)
  await phone.tap("close")
  // Sooner than it would by itself.
  await phone.until(({ state }) => state === "Rest", "the notice to go", 2_000)
  expect(await phone.pasted()).toBe(written(4, 5))
})

test("should leave nothing anywhere when the take is thrown away", async () => {
  await phone.openField("text")
  await record(6, 7)
  await phone.tap("cross")
  const { recent } = await phone.until(({ unsent, state }) => state === "Rest" && unsent === 0, "rest")
  expect(recent).toEqual([])
  await Bun.sleep(1_000)
  expect(await phone.typed()).toBeNull()
  expect(await phone.takeFiles()).toBe("")
  expect(await recording(6, 7)).toBeUndefined()
})

// Not the first take: a process that has just started may need longer to read the screen than a take waits for it.
test("should tell the server the names on the screen and what is around the cursor", async () => {
  await phone.openField("text", "Hello")
  await record(27)
  await phone.tap("tick")
  const { context } = await untilSaved(27)
  expect(context).toEqual({
    app: "Fields",
    before: "Hello",
    after: "",
    selected: "",
    terms: expect.arrayContaining(["Anna Karlsson", "getUserById"]),
  })
})

test("should replace the selected text, but not with an order that went wrong", async () => {
  // In "Hello brave world", the word in the middle.
  const selectWord = async () => {
    await phone.openField("text", "Hello brave world")
    await phone.shell("input keyevent" + " KEYCODE_DPAD_LEFT".repeat(6))
    await phone.shell("input keycombination KEYCODE_CTRL_LEFT KEYCODE_SHIFT_LEFT KEYCODE_DPAD_LEFT")
  }
  await selectWord()
  await record(40)
  await phone.tap("tick")
  await phone.until(({ state }) => state === "Done", "the tick")
  expect(await phone.typed()).toBe(`Hello ${written(40)} world`)
  expect((await untilSaved(40)).context).toMatchObject({ before: "Hello ", selected: "brave", after: " world" })

  await selectWord()
  backend.breakTexts()
  await record(41)
  await phone.tap("tick")
  const { notice } = await phone.until(({ state }) => state === "Noticing", "the notice")
  backend.holdTexts()()
  expect(notice).toBe(COPIED)
  expect(await phone.typed()).toBeNull()
})

test("should learn a name that someone corrects, until they undo it", async () => {
  const { openRouter } = backend.server
  const words = async () => (await backend.settings()).get()
  // Deleting with the Sooth keyboard looked like a correction too.
  openRouter.requests.length = 0
  openRouter.answer = () => completion("Post it in 4 of a.")
  openRouter.lesson = () => "<meaning>A name.</meaning><word>Zorva</word>"
  await phone.openField("text")
  await record(42)
  await phone.tap("tick")
  await phone.until(({ state }) => state === "Done", "the tick")
  backend.holdTexts()()
  // Before that, it can't have seen what there was to correct.
  await Bun.sleep(1_000)
  // What they write around it is nobody's business.
  await phone.shell("input text '%sBye%snow'")
  await Bun.sleep(3_000)
  expect(openRouter.requests.filter(({ user }) => user.includes("<heard>"))).toEqual([])
  const back = Array(" Bye now.".length).fill("KEYCODE_DPAD_LEFT").join(" ")
  await phone.shell(`input keyevent ${back}${" KEYCODE_DEL".repeat("4 of a".length)} && input text Zorva`)
  // Until then, they may still be writing it.
  await phone.shell("input keyevent KEYCODE_DPAD_RIGHT KEYCODE_DPAD_RIGHT")
  await phone.until(({ notice }) => notice === "Learned “Zorva”", "the notice", 15_000)
  expect(await phone.typed()).toBe("Post it in Zorva. Bye now")
  expect((await words()).mishearings).toEqual([{ word: "Zorva", heard: "4 of a" }])
  await phone.press("Undo")
  await phone.until(({ state }) => state === "Rest", "rest")
  await Bun.sleep(1_000)
  expect((await words()).words).toEqual(["Threa"])
})

test("should not type anything when the focus moved to a password", async () => {
  await phone.openField("text")
  await record(8, 9)
  await phone.openField("password", "hunter2")
  await phone.tap("tick")
  const { notice } = await phone.until(({ state }) => state === "Noticing", "the notice")
  expect(notice).toBe(COPIED)
  expect(await phone.typed()).toBeNull()
})

test("should have every word when the network was away for the middle of the take", async () => {
  await phone.openField("text")
  await phone.hear(joinAudio(spoken(10, 11), speak(...Array(60).fill(0)), spoken(12, 13)))
  await phone.tap("stone")
  await phone.until(({ settled }) => settled === said(10, 11), "the first words")
  await phone.network(false)
  await phone.until(({ problem }) => problem === "No connection. Still recording.", "the bubble to notice", 20_000)
  await phone.tap("close")
  await phone.until(({ problem }) => !problem, "it to close")
  await phone.network(true)
  await phone.until(({ settled }) => settled === said(10, 11, 12, 13), "the rest of the words", 30_000)
  // It closed that one, and not the next.
  await phone.network(false)
  await phone.until(({ problem }) => !!problem, "the bubble to notice again", 20_000)
  await phone.network(true)
  await phone.until(({ problem }) => !problem, "it to be over", 30_000)
  await phone.tap("tick")
  await phone.until(({ state }) => state === "Done", "the tick")
  expect(await phone.typed()).toBe(written(10, 11, 12, 13))
})

test("should free the bubble and tell later when the network stays away", async () => {
  await phone.openField("text")
  await phone.network(false)
  await phone.hear(spoken(14, 15))
  await phone.tap("stone")
  await Bun.sleep(1_500)
  await phone.tap("tick")
  const { notice } = await phone.until(({ state }) => state === "Noticing", "the notice", 20_000)
  expect(notice).toStartWith("Can’t reach the server.")
  await phone.until(({ state }) => state === "Rest", "the notice to go")
  await phone.network(true)
  await untilSaved(14, 15)
  expect(await phone.notifications()).toEqual([READY])
  expect(await phone.typed()).toBeNull()
})

test("should type two texts in the order they were spoken when the second starts while the first waits", async () => {
  await phone.openField("text")
  const release = backend.holdTexts()
  await record(16)
  await phone.tap("tick")
  await phone.until(({ state }) => state === "Waiting", "waiting")
  await Bun.sleep(400)
  await record(17)
  release()
  await phone.tap("tick")
  await phone.until(({ state, unsent }) => state === "Rest" && unsent === 0, "both")
  expect(await phone.typed()).toBe(`${written(16)} ${written(17)}`)
})

test("should type where the focus is when it moved before the text came", async () => {
  await phone.openField("text", "First")
  const release = backend.holdTexts()
  await record(18)
  await phone.tap("tick")
  await phone.openField("text", "Second")
  release()
  await phone.until(({ state }) => state === "Done", "the tick")
  expect(await phone.typed()).toBe(`Second ${written(18)}`)
})

test("should go on with the take when the phone is turned", async () => {
  await phone.openField("text")
  await phone.hear(joinAudio(spoken(19), speak(...Array(30).fill(0)), spoken(20)))
  await phone.tap("stone")
  await phone.until(({ settled }) => settled === said(19), "the first word")
  await phone.rotate(true)
  await phone.until(({ settled }) => settled === said(19, 20), "the second word")
  await phone.until(({ targets: { tick } }) => !!tick && tick[1] < 380, "the stone above the keys")
  await phone.tap("tick")
  await phone.until(({ state }) => state === "Done", "the tick")
  expect(await phone.typed()).toBe(written(19, 20))
})

test("should rest above the keys when the keyboard fills a phone that is turned", async () => {
  const isAbove = ({ state, targets: { stone } }: Inside) => state === "Rest" && !!stone && stone[1] < 380
  const restsAboveKeys = () => phone.until(isAbove, "the stone above the keys")
  await phone.openField("text", "Hello")
  await phone.rotate(true)
  await restsAboveKeys()
  await record(35)
  await phone.tap("cross")
  await restsAboveKeys()
})

test("should finish the take and tell when the service is switched off while recording", async () => {
  await phone.openField("text")
  await record(21, 22)
  await phone.switchBubble(false)
  await untilSaved(21, 22)
  expect(await phone.recordingService()).toBe(false)
  expect(await phone.notifications()).toEqual([READY])
  expect(await phone.typed()).toBeNull()
  await phone.switchBubble(true)
})

test("should finish the take with what it has and tell when the process was killed while recording", async () => {
  await phone.openField("text")
  await record(23, 24)
  await phone.kill()
  await phone.until(({ state, recent }) => state === "Rest" && recent.length === 1, "the bubble to come back", 90_000)
  await untilSaved(23, 24)
  expect(await phone.notifications()).toEqual([READY])
  expect(await phone.typed()).toBeNull()
})

test("should let a locked phone finish a take but show neither its words nor the bubble", async () => {
  await phone.openField("text")
  await record(28, 29)
  try {
    await phone.lock()
    expect(await phone.look()).toMatchObject({ state: "Recording", settled: "" })
    await phone.press("Expand")
    await phone.press("Finish")
    await phone.until(({ state, recent }) => state === "Rest" && recent.length === 1, "the text")
    expect(await phone.notifications()).toEqual([READY])
    expect((await phone.notificationRecords()).join()).not.toMatch(/zebra/i)
    await phone.until(({ targets }) => !targets.stone, "the bubble to go")
  } finally {
    await phone.unlock()
  }
  expect(await phone.typed()).toBeNull()
})

test("should show what became of a text once someone can see it when notifications are off", async () => {
  await phone.refuseNotifications()
  try {
    await phone.openField("text")
    const release = backend.holdTexts()
    await record(30)
    await phone.openField("none")
    await phone.tap("tick")
    await phone.until(({ state }) => state === "Waiting", "waiting")
    await Bun.sleep(400)
    await record(31)
    release()
    await phone.until(({ recent }) => recent.length === 1, "the first text")
    expect(await phone.look()).toMatchObject({ state: "Recording" })
    await phone.tap("cross")
    const { notice } = await phone.until(({ state }) => state === "Noticing", "the notice")
    expect(notice).toBe(NOT_TYPED)

    await phone.until(({ state }) => state === "Rest", "the notice to go")
    await phone.openField("text")
    await record(32)
    await phone.lock()
    await phone.tap("tick")
    await phone.until(({ state, recent }) => state === "Rest" && recent.length === 2, "the second text")
    await Bun.sleep(7_000)
    await phone.unlock()
    await phone.until((inside) => inside.notice === NOT_TYPED, "the notice after unlocking")
  } finally {
    if (await phone.isLocked()) await phone.unlock()
    await phone.allowNotifications()
  }
})

test("should say so when a recording ends because it can't get any longer", async () => {
  await phone.openField("text")
  await phone.network(false)
  await phone.hear(spoken(33))
  await phone.hurry(true)
  try {
    await phone.tap("stone")
    const { notice } = await phone.until(({ state }) => state === "Noticing", "the notice", 90_000)
    expect(notice).toStartWith("That was an hour")
    expect(await phone.recordedBytes()).toBe(60 * 60 * 32_000)
  } finally {
    await phone.hurry(false)
  }
})

test("should show and say that the microphone is off when it was off from the start", async () => {
  await phone.openField("text")
  await phone.hear(null)
  await phone.switchBubble(true, true)
  await phone.microphoneAllowed(false)
  try {
    await phone.tap("stone")
    const { problem } = await phone.until(({ problem }) => !!problem, "the problem")
    expect(problem).toBe("The microphone is off or in use by another app.")
    await phone.until(({ said }) => said.includes(problem!), "TalkBack to hear of it")
    await phone.tap("cross")
  } finally {
    await phone.microphoneAllowed(true)
  }
  await phone.openField("text")
  await record(34)
  await phone.openField("none")
  await phone.tap("tick")
  await phone.until(({ said }) => said.includes(COPIED), "TalkBack to hear of the notice")
  await phone.switchBubble(true)
})

// What the emulator's microphone hears is next to nothing, so it doesn't matter which words come of it.
test("should record with the real microphone while another app is in front", async () => {
  await phone.openField("text")
  await phone.hear(null)
  await phone.tap("stone")
  await phone.until(({ state }) => state === "Recording", "the panel")
  await Bun.sleep(1_000)
  const before = await phone.recordedBytes()
  await Bun.sleep(3_000)
  const seconds = ((await phone.recordedBytes()) - before) / 32_000
  expect(seconds).toBeWithin(2.5, 5)
  expect(await phone.microphones()).toBeGreaterThan(0)
  expect(await phone.recordingService()).toBe(true)
  expect(await phone.notifications()).toEqual(["Sooth is recording"])
  await phone.tap("tick")
  await phone.until(({ state, unsent }) => state !== "Waiting" && unsent === 0, "the end of the take")
})

test("should have neither words nor the token in the phone's logs", async () => {
  await phone.openField("text", "hunter2")
  await record(25, 26)
  await phone.tap("tick")
  await phone.until(({ state }) => state === "Done", "the tick")
  const logs = await phone.logs()
  expect(logs).toContain("Foreground service started")
  expect(logs).not.toMatch(/zebra|hunter2/i)
  expect(logs).not.toContain(backend.user.token)
})

// Last, as a crash leaves the service without its rights.
test("should tell the server of a crash, without what the error says", async () => {
  await phone.tell("crash")
  const reports = () =>
    backend.server.logs.filter(({ event }) => event === "device_diagnostic").map(({ fields }) => fields!)
  for (const deadline = Date.now() + 20_000; Date.now() < deadline; await Bun.sleep(100)) {
    if (reports().some(({ kind }) => kind === "crash") && reports().some(({ kind }) => kind === "exit")) break
  }
  const crash = reports().find(({ kind }) => kind === "crash")
  expect(crash?.detail).toStartWith("java.lang.IllegalStateException\n  at build.seer.sooth.TestReceiver")
  expect(JSON.stringify(reports())).not.toContain("swordfish")
  // Android starts it again a moment after the crash, also when it was switched off in between.
  await phone.until(({ state }) => state === "Rest", "the bubble back, perhaps without its rights")
  await phone.switchBubble(false)
  await phone.until(({ state }) => state === "None", "the bubble to go")
  await phone.switchBubble(true)
  await phone.until(({ stuck, state }) => !stuck && state === "Rest", "the bubble again")
})
