import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import { joinAudio, PAUSE, said, speak } from "../../server/test/test-server"
import { Backend, DEVICE_PORT } from "./backend"
import { Phone } from "./phone"

const CODE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/

let phone: Phone
let backend: Backend

beforeAll(async () => {
  phone = await Phone.connect()
  await phone.network(true)
  await phone.rotate(false)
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

async function dictate(...words: number[]): Promise<void> {
  await phone.hear(joinAudio(speak(...words), PAUSE))
  await phone.openField("text")
  await phone.tap("stone")
  await phone.until(({ settled }) => settled === said(...words), "the words in the panel")
  await phone.tap("tick")
}

test("should get from a fresh install to the first dictation", async () => {
  await backend.answerSignIn(await startSignIn(), true)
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
  await phone.see("Your texts will show up here")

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
  await phone.scrollDown()
  await phone.press("Sign out")
  await phone.see("Sign in")
  expect(await phone.look()).toMatchObject({ signedIn: false, recent: [] })
  expect(await backend.devices()).toHaveLength(devices.length - 1)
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
    await phone.openApp()
    await phone.see("1\u00a0recording is waiting to be sent.")
    await phone.scrollDown()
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
  await backend.useModel(false)
  try {
    await phone.hear(speak(12, 13))
    await phone.openField("text")
    await phone.tap("stone")
    const { notice } = await phone.until(({ state }) => state === "Noticing", "the notice")
    expect(notice).toStartWith("The server can’t use the model you chose under Speech to text.")
    await phone.openApp()
    await phone.see(notice!)
    await phone.see("Open settings")
  } finally {
    await backend.useModel(true)
  }
  await phone.goHome()
  await phone.openApp()
  await phone.see(written(12, 13))
  await phone.until(({ unsent }) => unsent === 0, "the recording to be saved")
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
