import { afterAll, beforeAll, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import type { LiveSettings } from "@sooth/client/live-settings"
import { createLinkKey, createRecoveryKey, identityFromRecoveryKey } from "@sooth/crypto"
import { gatewayLink, withLinkKey, type DevicePoll, type DeviceStart, type Me } from "@sooth/protocol"
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright-core"
import { completion, FAKE_PROVIDER, newTakeId, OWNER, range, speak, TestServer } from "../../server/test/harness"
import { settingsOn } from "../../../packages/client/test/settings"
import { buildDist, readWeb, serveWeb, type WebFiles } from "../build"

const WAIT_MS = 5_000
let browser: Browser
let files: WebFiles
beforeAll(async () => {
  await buildDist()
  ;[browser, files] = await Promise.all([chromium.launch({ channel: "chrome" }), readWeb()])
}, 20_000)
afterAll(() => browser.close())

const startServer = (env: Record<string, string> = {}) => new TestServer({ web: serveWeb(() => files) }, env)

/** One browser profile, noting everything a page complains about and every request body it sends. */
class Visitor {
  readonly problems: string[] = []
  readonly sent: string[] = []

  private constructor(
    readonly server: TestServer,
    readonly context: BrowserContext,
    readonly page: Page,
  ) {
    page.on("console", (message) => {
      if (message.type() === "error" || message.type() === "warning") {
        this.problems.push(`${message.text()} ${new URL(message.location().url || "about:blank").pathname}`)
      }
    })
    page.on("pageerror", (error) => this.problems.push(String(error)))
    page.on("request", (request) => this.sent.push(`${request.url()} ${request.postData() ?? ""}`))
  }

  static async open(server: TestServer, userAgent?: string): Promise<Visitor> {
    await server.ready
    const context = await browser.newContext({ baseURL: server.baseUrl, userAgent })
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
    context.setDefaultTimeout(WAIT_MS)
    return new Visitor(server, context, await context.newPage())
  }

  button = (name: string | RegExp) => this.page.getByRole("button", { name, exact: true })
  see = (text: string | RegExp) => this.page.getByText(text).first().waitFor()
  heading = (name: string | RegExp) => this.page.getByRole("heading", { name }).waitFor()

  async signIn(path = "/app"): Promise<void> {
    await this.page.goto(path)
    await this.page.getByRole("link", { name: "Sign in with Google" }).click()
  }

  /** Signs in for the first time and saves the key. */
  async setUp(): Promise<string> {
    await this.signIn()
    const key = await this.saveKey()
    await this.notNow()
    await this.heading("What you say will show up here")
    return key
  }

  /** Lets passkeys work without anyone there. */
  async addAuthenticator({ isUserVerified = true, hasPrf = true } = {}): Promise<void> {
    const cdp = await this.context.newCDPSession(this.page)
    await cdp.send("WebAuthn.enable")
    const abilities = { hasResidentKey: true, hasUserVerification: true, isUserVerified, hasPrf }
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", ...abilities },
    })
  }

  async saveKey(): Promise<string> {
    const key = await this.readKey()
    await this.button("I’ve saved it").click()
    await this.page.getByLabel(/last four characters/i).fill(key.slice(-4))
    await this.button("Continue").click()
    return key
  }

  /** The stone has come to what it holds, and shows it. */
  still = () => this.page.locator(".held:not([style*=opacity])").waitFor()

  notNow = () => this.button("Not now").click()

  async readKey(): Promise<string> {
    const text = await this.page.getByLabel("Recovery key", { exact: true }).innerText()
    return text.trim().split(/\s+/).join("-")
  }

  async unlock(key: string): Promise<void> {
    await this.page.getByLabel("Recovery key").fill(key)
    await this.button("Unlock").click()
  }

  async cookie(): Promise<string> {
    const session = (await this.context.cookies()).find(({ name }) => name === "sooth_session")!
    return `sooth_session=${session.value}`
  }

  /** A device that dictates through the take socket. Returns the take's id. */
  async dictation(): Promise<(...words: number[]) => Promise<string>> {
    const token = await this.server.pairDevice(await this.cookie())
    return async (...words) => {
      const takeId = newTakeId()
      const take = await this.server.openTake(token, { takeId })
      const audio = speak(...words)
      take.sendAudio(audio)
      take.send({ type: "finish", bytes: audio.length })
      await take.waitFor("saved")
      return takeId
    }
  }

  /** The settings as another device of the account has them. */
  async settings(key: string): Promise<LiveSettings> {
    const { pieces } = await identityFromRecoveryKey(key)
    return settingsOn(this.server.baseUrl, await this.server.pairDevice(await this.cookie()), pieces)
  }

  storedKeys(): Promise<{ id: string; key: unknown }[]> {
    return this.page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const opening = indexedDB.open("sooth")
          opening.onerror = () => reject(opening.error)
          opening.onsuccess = () => {
            const db = opening.result
            const store = db.transaction("keys").objectStore("keys")
            const ids = store.getAllKeys()
            const keys = store.getAll()
            keys.onsuccess = () => {
              db.close()
              resolve(ids.result.map((id, i) => ({ id: String(id), key: keys.result[i] })))
            }
          }
        }),
    )
  }

  /** Leaves no complaints but the failed requests a test is about, which Chrome reports by itself. */
  async finish(...expected: RegExp[]): Promise<void> {
    await this.context.close()
    // Whoever isn't signed in yet gets a 401 from the first request.
    const allowed = [/status of 401.* \/api\/me$/, ...expected]
    expect(this.problems.filter((problem) => !allowed.some((pattern) => pattern.test(problem)))).toEqual([])
  }
}

test("should make a key, keep it out of reach and open the first take when someone signs in", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  await visitor.signIn()
  const key = await visitor.readKey()

  await visitor.button("Copy key").click()
  await visitor.see("Copied")
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(key)
  const downloading = page.waitForEvent("download")
  await page.getByRole("link", { name: "Download" }).click()
  expect(readFileSync(await (await downloading).path(), "utf8")).toBe(`${key}\n`)

  await visitor.button("I’ve saved it").click()
  await visitor.heading("Check that you saved it")
  expect(await page.locator("body").innerText()).not.toContain(key.slice(-4))
  await page.getByLabel(/last four characters/i).fill("UUUU")
  await visitor.button("Continue").click()
  await visitor.see("that makes a new key, and the one you saved would open nothing")
  await visitor.button("Show the key again").click()
  expect(await visitor.readKey()).toBe(key)
  await visitor.button("I’ve saved it").click()
  const me = async () => (await (await server.request("GET", "/api/me", await visitor.cookie())).json()) as Me
  expect((await me()).publicKey).toBeNull()

  await page.getByLabel(/last four characters/i).fill(key.slice(-4).toLowerCase())
  await visitor.button("Continue").click()
  await visitor.notNow()
  await visitor.heading("What you say will show up here")
  expect(await visitor.storedKeys()).toEqual([{ id: (await me()).id, key }])

  const bare = key.replaceAll("-", "")
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))
  for (const text of [stored, ...visitor.sent]) {
    expect(text.replaceAll("-", "")).not.toContain(bare)
    // Not even the four characters that were typed back.
    expect(text).not.toContain(key.slice(-9))
  }
  // Only that the navigation is there, for the next page to start with.
  expect(stored).toBe('[{"nav":""},{}]')

  const dictate = await visitor.dictation()
  await dictate(8)
  await dictate(1, 2)
  await visitor.see("ZEBRA1 ZEBRA2")
  await dictate(3)
  await visitor.see("ZEBRA3")
  const newestFirst = ["ZEBRA3", "ZEBRA1 ZEBRA2", "ZEBRA8"].map((text) => expect.stringContaining(text))
  expect(await page.locator(".take").allInnerTexts()).toEqual(newestFirst)
  await page.reload()
  await visitor.see("ZEBRA1 ZEBRA2")
  expect(await page.locator(".take").allInnerTexts()).toEqual(newestFirst)
  await visitor.finish()
}, 20_000)

test("should let a password manager save the key and fill it in", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  await visitor.signIn()
  const key = await visitor.readKey()
  const username = page.locator("form input[autocomplete=username]")

  await visitor.button("Save in your password manager").click()
  const saving = page.locator("form input[type=password][autocomplete=new-password]")
  await visitor.button("Save").click()
  await visitor.heading("Check that you saved it")
  expect(await saving.count()).toBe(0)
  const filling = page.locator("form input[type=password][autocomplete=current-password]")
  expect(await filling.inputValue()).toBe("")
  // Four characters would do on the other way, but a password manager could take them for the new key.
  await filling.fill(key.slice(-4))
  await visitor.button("Continue").click()
  await visitor.see("That isn’t your key.")
  expect(await username.inputValue()).toBe(OWNER)
  await filling.fill(key)
  await visitor.button("Continue").click()
  await visitor.notNow()

  await page.getByRole("link", { name: "Settings" }).click()
  await page.getByRole("link", { name: "Save your key" }).click()
  expect(await visitor.readKey()).toBe(key)
  await visitor.button("Save in your password manager").click()
  await page.waitForFunction((key) => document.querySelector<HTMLInputElement>("[type=password]")?.value === key, key)
  // Firefox doesn't offer to save a value that is the field's default as well.
  expect(await saving.evaluate((field: HTMLInputElement) => field.defaultValue)).toBe("")
  expect(await username.inputValue()).toBe(OWNER)
  await visitor.button("Save").click()
  await filling.fill(key)
  await visitor.button("Show").click()
  expect(await page.getByLabel("Recovery key").getAttribute("type")).toBe("text")
  await visitor.button("Continue").click()
  await visitor.heading("Settings")
  for (const text of visitor.sent) expect(text).not.toContain(key.slice(0, 9))
  await visitor.finish()
}, 20_000)

test.each([
  ["it is cancelled", { isUserVerified: false }, "The passkey wasn’t set up."],
  ["it can’t encrypt the key", { hasPrf: false }, "This passkey can’t encrypt anything"],
])("should say so when no passkey comes of it because %s", async (_why, abilities, message) => {
  const visitor = await Visitor.open(startServer())
  await visitor.addAuthenticator(abilities)
  await visitor.signIn()
  await visitor.saveKey()
  await visitor.button("Create a passkey").click()
  await visitor.see(message)
  await visitor.see("save your recovery key in your password manager instead")
  await visitor.notNow()
  await visitor.heading("What you say will show up here")
  await visitor.finish()
}, 20_000)

test("should open takes in another browser with the right key only", async () => {
  const server = startServer()
  const first = await Visitor.open(server)
  const key = await first.setUp()
  await (await first.dictation())(7)

  const second = await Visitor.open(server)
  await second.signIn()
  await second.heading("Unlock this browser")
  await second.unlock(await createRecoveryKey())
  await second.see("That key is for another account")
  await second.unlock(key.slice(0, -1))
  await second.see("That isn’t a whole recovery key")
  expect(await second.storedKeys()).toEqual([])

  await second.page.getByRole("link", { name: "Settings" }).click()
  await second.see("Unlock this browser")
  await second.page.getByRole("link", { name: "Words" }).click()
  await second.heading("Unlock this browser")
  await second.unlock(key.toLowerCase())
  await second.notNow()
  await second.heading("Words")
  await second.page.getByRole("link", { name: "History" }).click()
  await second.see("ZEBRA7")
  await second.page.reload()
  await second.see("ZEBRA7")

  // What one page changes shows on the other.
  for (const { page } of [first, second]) await page.getByRole("link", { name: "Words" }).click()
  await first.page.getByLabel("Add a name or term").fill("Anna")
  await first.button("Add").click()
  await second.button("Remove Anna").waitFor()
  await first.finish()
  await second.finish()
}, 20_000)

test("should send someone to the existing key when another window made one first", async () => {
  const server = startServer()
  const late = await Visitor.open(server)
  await late.signIn()
  const unused = await late.readKey()
  const storing = await Visitor.open(server)
  await storing.signIn()
  await storing.readKey()
  const first = await Visitor.open(server)
  const key = await first.setUp()

  await storing.button("Save in your password manager").click()
  await storing.see("A key was already made for this account")
  expect(await storing.page.locator("[type=password]").inputValue()).toBe("")
  await storing.finish()

  await late.button("I’ve saved it").click()
  await late.page.getByLabel(/last four characters/i).fill(unused.slice(-4))
  await late.button("Continue").click()
  await late.see("A key was already made for this account")
  await late.unlock(key)
  await late.notNow()
  await late.heading("What you say will show up here")
  await late.finish(/status of 409/)
  await first.finish()
}, 20_000)

test("should transcribe a take again and leave the choice of text to whoever asked", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  await (await visitor.settings(await visitor.setUp())).change(FAKE_PROVIDER)
  const dictate = await visitor.dictation()
  // Loud, and never the same for long, or nothing would be left of it after Opus.
  const sound = [9000, -9000, 9000, -9000]
  await dictate(...sound)
  await visitor.see("ZEBRA9000")
  const stone = page.locator(".held")
  const again = visitor.button("Transcribe again")

  server.provider.hears = 1
  const waiting = Promise.withResolvers<void>()
  server.openRouter.answer = async ({ transcript }) => {
    await waiting.promise
    return completion(transcript.toUpperCase())
  }
  await again.click()
  await visitor.see("Transcribing again")
  await visitor.button("Cancel").click()
  await again.waitFor()
  expect(await again.evaluate((button) => button === document.activeElement)).toBe(true)

  // It stays in the stone when there is a newer one.
  for (let i = 0; i < 4; i++) await page.keyboard.down("Enter")
  await page.keyboard.up("Enter")
  await visitor.see("Transcribing again")
  waiting.resolve()
  await visitor.button("Use the new text").waitFor()
  server.provider.hears = 2
  await dictate(...sound)
  await page.locator(".take", { hasText: "ZEBRA2" }).waitFor()
  server.provider.hears = 1
  await stone.getByText("ZEBRA1").first().waitFor()
  await page.getByText("Old", { exact: true }).click()
  await stone.getByText("ZEBRA9000").first().waitFor()
  // The list tells where it is, and it is there for someone who has been elsewhere.
  await page.locator(".take", { hasText: "ZEBRA2" }).click()
  await page.locator(".take", { hasText: "New text" }).click()
  await visitor.button("Use the new text").waitFor()
  await page.getByRole("link", { name: "Words" }).click()
  await page.getByRole("link", { name: "History" }).click()
  await visitor.button("Keep the old one").click()
  await stone.getByText("ZEBRA9000").first().waitFor()
  await again.click()
  await visitor.button("Use the new text").click()
  await again.waitFor()
  await stone.getByText("ZEBRA1").first().waitFor()

  await again.click()
  await visitor.see("It came out the same")
  await page.reload()
  await page.locator(".take", { hasText: "ZEBRA1" }).waitFor()
  expect(await page.getByText("ZEBRA9000").count()).toBe(0)
  await visitor.finish()
}, 20_000)

test("should show a take as said and as written, copy it and delete it", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  await visitor.setUp()
  const dictate = await visitor.dictation()
  await dictate(9)
  server.openRouter.answer = () => completion("Zebra1, zebra3!")
  await dictate(1, 2, 3)
  await page.reload()
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText())

  await visitor.see("Zebra1, zebra3!")
  await visitor.button("Copy").click()
  await visitor.see("Copied")
  expect(await clipboard()).toBe("Zebra1, zebra3!")

  expect(await page.locator("del").allInnerTexts()).toEqual(["zebra2"])
  expect(await page.locator(".held .said").innerText()).toEndWith("zebra1 zebra2 zebra3")

  await visitor.button("Delete").focus()
  // Holding the key down repeats it.
  for (let i = 0; i < 4; i++) await page.keyboard.down("Enter")
  await page.keyboard.up("Enter")
  await visitor.button("Delete for good").waitFor()
  expect(server.blobs()).toHaveLength(2)
  await page.keyboard.press("Enter")
  await visitor.see("Deleted")
  await page.locator(".held", { hasText: "ZEBRA9" }).waitFor()
  await page.reload()
  await visitor.see("ZEBRA9")
  expect(await page.getByText("Zebra1").count()).toBe(0)
  expect(server.blobs()).toHaveLength(1)
  await visitor.finish()
}, 20_000)

test("should find a take on an older page and keep the list when one can't be opened", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  await visitor.setUp()
  const dictate = await visitor.dictation()
  await dictate(999)
  const others = Array.from({ length: 51 }, (_, i) => i + 1).values()
  const work = async () => {
    for (const word of others) await dictate(word)
  }
  await Promise.all([work(), work(), work()])
  // Of those, the last to be saved may have started before another one.
  await dictate(52)

  // The newest one arrives damaged.
  await page.route("**/api/recordings?*", async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    if (!route.request().url().includes("before")) body.recordings[0].payload = btoa("x".repeat(80))
    await route.fulfill({ response, json: body })
  })
  await page.reload()
  await visitor.see("This one can’t be opened with your key")
  expect(await page.locator(".take").count()).toBe(50)

  await page.getByRole("searchbox").fill("zebra999")
  await visitor.see("1 found")
  expect(await page.locator(".take").allInnerTexts()).toEqual([expect.stringContaining("ZEBRA999")])
  await page.getByRole("searchbox").fill("okapi")
  await visitor.see("Nothing found")

  // What a page that fails leaves to be searched.
  await page.route(/before=/, (route) => route.abort())
  await page.reload()
  await visitor.see("This one can’t be opened with your key")
  await page.getByRole("searchbox").fill("zebra999")
  await visitor.see("0 found in the 50 searched so far.")
  await page.unroute(/before=/)
  await visitor.button("Try again").click()
  await visitor.see("1 found")

  await page.getByRole("searchbox").fill("")
  await page.reload()
  await visitor.see("This one can’t be opened with your key")
  await page.locator(".take").last().scrollIntoViewIfNeeded()
  await page.waitForFunction(() => document.querySelectorAll(".take").length === 53)
  await visitor.finish(/ERR_FAILED/)
}, 30_000)

test("should keep words and settings after a reload, and put back what couldn't be saved", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  const key = await visitor.setUp()
  await page.getByRole("link", { name: "Words" }).click()
  expect(await page.evaluate(() => document.activeElement!.textContent)).toBe("Words")
  await page.getByLabel("Add a name or term").fill("Threa, getUserById\nKristianstad,threa")
  await page.keyboard.press("Enter")
  await visitor.button("Remove Kristianstad").click()
  // A press anywhere else takes the question back.
  await page.getByText("Kristianstad", { exact: true }).click()
  await visitor.button("Remove Kristianstad").click()
  await visitor.button("Remove Kristianstad for good").click()
  const saved = async () => (await visitor.settings(key)).get()
  while ((await saved()).words.join() !== "threa,getUserById") await Bun.sleep(20)
  await page.reload()
  await visitor.button("Remove getUserById").waitFor()
  expect(await page.locator(".words li").allInnerTexts()).toEqual(["threa", "getUserById"])

  await page.getByRole("link", { name: "Settings" }).click()
  const level = (name: string) => page.getByRole("radio", { name })
  const example = page.getByText("So, um, can we move the meeting")
  await page.getByText("Tidies up").click()
  expect(await example.count()).toBe(0)
  await page.locator(".option", { hasText: "Light" }).click()
  await example.waitFor()
  await page.getByText("Tidies up").click()
  expect(await example.isVisible()).toBe(false)
  while ((await saved()).cleanupLevel !== "light") await Bun.sleep(20)
  await page.reload()
  await page.getByText("Tidies up").click()
  await level("Light").and(page.locator(":checked")).waitFor({ state: "attached" })

  const onlyMyVoice = page.getByRole("checkbox", { name: "Only my voice" })
  await (await visitor.settings(key)).change({ transcriptionModel: "soniox/stt-rt-v6" })
  await page.getByText("Only my voice").click()
  while (!(await saved()).onlyMyVoice) await Bun.sleep(20)
  await page.getByText("Listens").click()
  await page.getByLabel("Find a language").fill("thai")
  const maker = (name: string) => page.getByRole("region", { name })
  await maker("Soniox").getByText("Understands Thai").waitFor()
  await maker("AssemblyAI").getByText("Doesn’t understand Thai").waitFor()
  await page.getByLabel("Find a language").fill("klingon")
  await visitor.see("None of them lists that language.")
  await maker("Deepgram").getByText("Nova-3, Standard").click()
  while ((await saved()).transcriptionModel !== "deepgram/nova-3-prerecorded") await Bun.sleep(20)
  await visitor.button("Show all 54").click()
  await visitor.see("Ukrainian")
  await visitor.see("Works when ElevenLabs Scribe v3 Live or Soniox v6 Live listens.")
  expect(await onlyMyVoice.isDisabled()).toBe(true)
  expect(await onlyMyVoice.isChecked()).toBe(false)
  await maker("Soniox").getByText("v6 Live").click()
  await page.getByText("Leaves out the TV and other people").waitFor()
  expect(await onlyMyVoice.isChecked()).toBe(true)

  const spoken = page.locator(".row", { hasText: /^Languages/ })
  await spoken.click()
  const add = page.getByRole("combobox", { name: "Add a language" })
  await add.pressSequentially("swe")
  await page.getByRole("option", { name: "Swedish" }).click()
  await add.pressSequentially("e")
  await page.getByRole("option", { selected: true }).getByText("English").waitFor()
  await page.keyboard.press("ArrowDown")
  await page.getByRole("option", { selected: true }).getByText("Estonian").waitFor()
  await page.keyboard.press("ArrowUp")
  await page.keyboard.press("Enter")
  await add.pressSequentially("fin")
  await page.keyboard.press("Escape")
  await visitor.see("Sooth only listens for these.")
  await spoken.getByText("English, Swedish").waitFor()
  await visitor.button("Remove English").click()
  await spoken.getByText("Swedish", { exact: true }).waitFor()
  while ((await saved()).languages.join() !== "sv") await Bun.sleep(20)
  expect((await saved()).onlyLanguages).toBe(true)

  const instructions = page.getByLabel("How should your text turn out?")
  await page.getByText("Your instructions").click()
  await instructions.fill("Never end with a period.\nWrite lists as bullets.")
  await visitor.button("Save instructions").click()
  while (!(await saved()).cleanupInstructions) await Bun.sleep(20)
  await page.reload()
  await page.getByText("Your instructions").click()
  expect(await instructions.inputValue()).toBe("Never end with a period.\nWrite lists as bullets.")
  expect(await visitor.button("Save instructions").isDisabled()).toBe(true)

  await visitor.context.setOffline(true)
  await page.getByText("Tidies up").click()
  await page.locator(".option", { hasText: "Off" }).click()
  await visitor.see("That wasn’t saved. Can’t reach Sooth.")
  expect(await level("Light").isChecked()).toBe(true)
  // It covers none of what is in the stone.
  await page.getByRole("link", { name: "Words" }).click()
  await visitor.button("Remove threa").click()
  await visitor.button("Remove threa for good").click()
  await visitor.see("Your words weren’t saved. Can’t reach Sooth.")
  await page.setViewportSize({ width: 390, height: 780 })
  await visitor.button("Add a snippet").click()
  await visitor.still()
  const [notice, stone] = [await page.locator(".notice p").boundingBox(), await page.locator(".held").boundingBox()]
  expect(notice!.y + notice!.height).toBeLessThanOrEqual(stone!.y)
  await visitor.finish(/ERR_INTERNET_DISCONNECTED/)
}, 20_000)

test("should try instructions on someone's own recordings before they are saved", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  const key = await visitor.setUp()
  const dictate = await visitor.dictation()
  for (const word of [1, 2, 3, 4]) await dictate(word, 9)
  const open = async () => {
    await page.getByRole("link", { name: "Settings" }).click()
    await page.getByRole("button", { name: /^Your instructions/ }).click()
    await visitor.still()
  }
  const tries = page.locator(".try")
  const pin = visitor.button("Try your instructions on this")

  // Without the nine, but not for one of them.
  server.openRouter.answer = ({ system, transcript }) => {
    if (transcript.includes("zebra3")) return new Response("no", { status: 502 })
    const text = system.includes("Leave out nines") ? transcript.replace(" zebra9", "") : transcript
    return completion(text.toUpperCase())
  }
  await open()
  await page.getByLabel("How should your text turn out?").fill("Leave out nines")
  await visitor.button("Try").click()
  await tries.getByText("ZEBRA4", { exact: true }).waitFor()
  await tries.getByText("ZEBRA2", { exact: true }).waitFor()
  await visitor.see("Tidying up didn’t work this time. Try again.")
  expect(await tries.count()).toBe(3)
  expect(await tries.first().locator("del").innerText()).toBe("ZEBRA9")
  await visitor.see("These are your latest")
  expect(server.openRouter.requests.at(-1)!.user).toContain("zebra9")
  expect((await visitor.settings(key)).get().cleanupInstructions).toBe("")

  // The one that someone pinned, also when that isn't one of the latest.
  await page.getByRole("link", { name: "History" }).click()
  await page.locator(".take", { hasText: "ZEBRA1" }).click()
  await visitor.still()
  await pin.click()
  await visitor.see("Your instructions will be tried on this one.")
  await open()
  await page.getByLabel("How should your text turn out?").fill("Leave out nines")
  await visitor.button("Try").click()
  await tries.getByText("ZEBRA1", { exact: true }).waitFor()
  expect(await tries.count()).toBe(1)
  expect(await tries.getByRole("button", { name: /^Try your instructions on this, Today / }).getAttribute("aria-pressed")).toBe("true")
  await visitor.button("Save instructions").click()
  while (!(await visitor.settings(key)).get().cleanupInstructions) await Bun.sleep(20)
  await page.getByLabel("How should your text turn out?").fill("")
  await visitor.button("Try").click()
  await visitor.see(", stays the same")

  await page.getByRole("link", { name: "History" }).click()
  await page.locator(".take", { hasText: "ZEBRA1" }).click()
  await visitor.button("Delete").click()
  await visitor.button("Delete for good").click()
  while ((await visitor.settings(key)).getExamples().length) await Bun.sleep(20)
  await visitor.finish(/status of 502/)
}, 20_000)

test("should connect someone's own models once, through sign-in, for all of their devices", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  const secret = "s".repeat(43)
  const desk = { name: "Desk", url: "http://desk.test:7717", secret, certificate: null }
  await visitor.signIn(gatewayLink(server.baseUrl, desk).replace(server.baseUrl, ""))
  const key = await visitor.saveKey()
  await visitor.notNow()
  await visitor.heading("Use your own models?")
  await visitor.see("“Desk” at desk.test:7717")
  await visitor.see("The way there isn’t encrypted.")
  const gateway = async () => (await visitor.settings(key)).getGateway()
  expect(await gateway()).toBeNull()
  await visitor.button("Connect").click()
  await visitor.heading("Desk is connected")
  expect(await gateway()).toEqual(expect.objectContaining({ ...desk, on: true, meanwhile: false }))
  expect(page.url()).not.toContain(secret)
  expect(visitor.sent.join()).not.toContain(secret)

  await page.getByRole("link", { name: "Go to settings" }).click()
  const own = page.getByRole("button", { name: /^Your own models/ })
  await own.waitFor()
  expect(await page.getByText("Listens", { exact: true }).count()).toBe(0)
  await own.click()
  await visitor.see("Your own models work in the apps for Mac, Linux and Android, not in a browser.")
  await page.getByText("Use Sooth’s models meanwhile").click()
  while (!(await gateway())!.meanwhile) await Bun.sleep(20)
  await page.getByText("On all your devices.").click()
  await page.getByText("Listens", { exact: true }).waitFor()
  while ((await gateway())!.on) await Bun.sleep(20)
  await visitor.button("Disconnect Desk").click()
  await visitor.button("Disconnect all devices Desk").click()
  await own.waitFor({ state: "detached" })
  while (await gateway()) await Bun.sleep(20)

  await page.goto("/app/connect")
  await visitor.heading("That link isn’t complete")
  await visitor.finish()
}, 20_000)

test("should let someone write a whole prompt, try it, and go back to Sooth's own", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  const key = await visitor.setUp()
  await (await visitor.dictation())(1)
  const saved = async () => (await visitor.settings(key)).get()
  const prompt = page.getByLabel("What the model is told")
  await page.getByRole("link", { name: "Settings" }).click()
  await page.getByRole("button", { name: /^Whole prompts/ }).click()
  await page.locator("textarea:enabled").waitFor()
  const sooths = await prompt.inputValue()
  expect(sooths).toContain("Hard rules")
  expect(await visitor.button("Save prompt").isDisabled()).toBe(true)

  server.openRouter.answer = ({ system }) => completion(system.startsWith("Shout.") ? "LOUD" : "quiet")
  await prompt.fill("Shout.")
  await visitor.button("Try").click()
  await page.locator(".try").getByText("LOUD", { exact: true }).waitFor()
  await visitor.button("Save prompt").click()
  while ((await saved()).tidyUpPrompt !== "Shout.") await Bun.sleep(20)

  await page.locator(".option", { hasText: "Change" }).click()
  expect(await prompt.inputValue()).toContain("<changed>")
  await prompt.fill("Do it, and answer with <changed>.")
  await visitor.see("Sooth finds the answer by <new_text/>, so ask for it.")
  await visitor.button("Save prompt").click()
  while (!(await saved()).changePrompt) await Bun.sleep(20)

  await page.reload()
  await page.getByText("Yours: Tidy up, Change").click()
  expect(await prompt.inputValue()).toBe("Shout.")
  await visitor.button("Back to Sooth’s").click()
  await visitor.button("Lose yours").click()
  while ((await saved()).tidyUpPrompt) await Bun.sleep(20)
  expect(await prompt.inputValue()).toBe(sooths)
  await visitor.finish()
}, 20_000)

test("should let a device in through sign-in, and remove it again", async () => {
  const server = startServer()
  const start = async (name: string) =>
    (await (
      await server.request("POST", "/api/device/start", null, { name, kind: "cli" })
    ).json()) as DeviceStart
  const poll = async ({ deviceCode }: DeviceStart) =>
    (await server.request("POST", "/api/device/poll", null, { deviceCode })).json()
  const visitor = await Visitor.open(server)
  const { page } = visitor

  const laptop = await start("Laptop")
  await visitor.signIn(new URL(laptop.approveUrl).pathname + new URL(laptop.approveUrl).search)
  await visitor.heading("Let a device use Sooth?")
  await visitor.see("It says its name is “Laptop”.")
  await visitor.see("If you didn’t start this, press Deny.")
  await visitor.see(laptop.userCode)
  await visitor.button("Allow").click()
  await visitor.heading("Go back to your terminal")
  expect(new URL(page.url()).search).toBe("")
  expect(await poll(laptop)).toMatchObject({ status: "approved", email: OWNER })

  const other = await start("Other")
  await page.reload()
  await visitor.heading("Connect a device")
  await page.getByLabel("Code on your device").fill("ZZZZ-ZZZZ")
  await visitor.button("Continue").click()
  await visitor.heading("That code doesn’t work")
  await page.getByLabel("Code on your device").fill(other.userCode.toLowerCase())
  await visitor.button("Continue").click()
  await visitor.button("Deny").click()
  await visitor.heading("Not let in")
  expect(await poll(other)).toEqual({ status: "denied" })

  await page.getByRole("link", { name: "Sooth" }).click()
  await visitor.saveKey()
  await visitor.notNow()
  await page.getByRole("link", { name: "Settings" }).click()
  await visitor.button(/^Devices/).click()
  await visitor.button("Remove Laptop").click()
  await visitor.button("Remove for good Laptop").click()
  await visitor.see("Removed")
  await page.getByText("Laptop").first().waitFor({ state: "detached" })
  await visitor.finish(/status of 404.* \/api\/device\/request$/)
}, 20_000)

test("should give a new device the key through the link that someone signs up with", async () => {
  const server = startServer()
  const device = (await (
    await server.request("POST", "/api/device/start", null, { name: "Pixel", kind: "android" })
  ).json()) as DeviceStart
  const linkKey = await createLinkKey()
  const visitor = await Visitor.open(server)
  await visitor.signIn(withLinkKey(device.approveUrl, linkKey.publicKey))
  const key = await visitor.saveKey()
  await visitor.see("It gets your key")
  await visitor.see(device.userCode)
  await visitor.button("Allow").click()
  await visitor.heading("Go back to the Sooth app")
  const res = await server.request("POST", "/api/device/poll", null, { deviceCode: device.deviceCode })
  const poll = (await res.json()) as DevicePoll & { status: "approved" }
  expect(await linkKey.open(poll.sealedKey!)).toBe(key)
  // The server could only pass on its own, so it must not even know this one.
  for (const text of visitor.sent) expect(text).not.toContain(linkKey.publicKey)
  expect(await visitor.page.evaluate(() => sessionStorage.length)).toBe(0)
  await visitor.finish()
}, 20_000)

test("should unlock a browser from another one, and hand over nothing for the code alone", async () => {
  const server = startServer()
  const first = await Visitor.open(server)
  const key = await first.setUp()
  const second = await Visitor.open(server)
  await second.signIn()
  await second.button("Use a browser that’s already unlocked").click()
  await second.page.getByRole("img", { name: "QR code of the link" }).waitFor()
  await second.button("Copy link").click()
  await second.see("Copied")
  const link = await second.page.evaluate(() => navigator.clipboard.readText())

  await first.page.goto(link.split("#")[0]!)
  await first.see("The code alone can’t unlock it.")
  expect(await first.button("Allow").count()).toBe(0)
  await first.page.goto("/app/words")
  await first.page.goto(link)
  await first.heading("Unlock another browser?")
  await first.button("Allow").click()
  await first.heading("Go back to your other browser")
  await second.notNow()
  await second.heading("What you say will show up here")
  expect((await second.storedKeys()).map(({ key }) => key)).toEqual([key])
  for (const text of [...first.sent, ...second.sent]) expect(text).not.toContain(link.split("#key=")[1]!)
  await first.finish()
  await second.finish()
}, 20_000)

test("should unlock with a passkey instead of the key", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  await visitor.addAuthenticator()
  await visitor.signIn()
  const key = await visitor.saveKey()
  await visitor.button("Create a passkey").click()
  await visitor.heading("What you say will show up here")
  for (const text of visitor.sent) expect(text).not.toContain(key.slice(0, 9))

  const { page } = visitor
  await page.getByRole("link", { name: "Settings" }).click()
  await visitor.button(/^Passkeys/).click()
  await visitor.see("Made in Chrome on Linux")
  await visitor.button(/^Add a passkey/).click()
  await visitor.see("You already have a passkey for Sooth there.")
  await visitor.button(/^Sign out/).click()
  await page.getByRole("link", { name: "Sign in with Google" }).click()
  await page.getByRole("link", { name: "Unlock this browser" }).click()
  await visitor.button("Use your passkey").click()
  await visitor.heading("What you say will show up here")
  expect((await visitor.storedKeys()).map(({ key }) => key)).toEqual([key])

  await page.getByRole("link", { name: "Settings" }).click()
  await visitor.button(/^Passkeys/).click()
  await visitor.button(/^Remove Chrome/).click()
  await visitor.button(/^Remove for good/).click()
  await visitor.see("Removed")
  expect(await page.getByText("Made in Chrome").count()).toBe(0)
  await visitor.finish()
}, 20_000)

test("should sign in with a code from an email, also when the page was closed to read it", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  const start = await server.request("POST", "/api/device/start", null, { name: "Phone", kind: "android" })
  const { userCode } = (await start.json()) as DeviceStart
  await page.goto(`/app/device?code=${userCode}`)
  const address = page.getByLabel("Or get a code by email")
  await address.fill("owner@")
  await address.press("Enter")
  await visitor.see("That isn’t an email address.")
  await address.fill(OWNER)
  await visitor.button("Send code").click()
  await visitor.see(`We’ve sent a code to ${OWNER}`)

  await page.reload()
  const code = page.getByLabel("Six-digit code")
  await code.fill("12345")
  await visitor.button("Sign in").click()
  await visitor.see("The code is six digits.")
  await code.fill("999999")
  await visitor.button("Sign in").click()
  await visitor.see("That isn’t the code.")
  await visitor.button("Send a new code or use Google").click()
  await address.fill(OWNER)
  await visitor.button("Send code").click()
  await visitor.see(`We’ve sent a code to ${OWNER}`)
  await code.fill(`${server.workOs.emails.at(-1)!.code.slice(0, 3)} ${server.workOs.emails.at(-1)!.code.slice(3)}`)
  await code.press("Enter")
  await visitor.see("It will act as owner@example.com")
  await visitor.finish(/status of 40[01]/)
}, 20_000)

test("should put an address on the waitlist until an owner invites it", async () => {
  const server = startServer()
  const owner = await Visitor.open(server)
  await owner.setUp()

  const friend = await Visitor.open(server)
  server.workOs.account = "friend@example.com"
  await friend.signIn("/app/device?code=ABCD-1234")
  await friend.heading("You’re on the waitlist")
  const again = friend.page.getByRole("link", { name: "Sign in with Google" })
  expect(await again.getAttribute("href")).toBe("/login?next=%2Fapp%2Fdevice%3Fcode%3DABCD-1234")
  await friend.see("We’ll write to friend@example.com when you can start using Sooth.")


  const other = await Visitor.open(server)
  await other.page.goto("/")
  await other.page.getByRole("link", { name: "Join the waitlist" }).click()
  await other.page.getByLabel(/code by email/).fill("other@example.com")
  await other.button("Send code").click()
  await other.page.getByLabel("Six-digit code").fill("100000")
  await other.page.getByLabel("Six-digit code").press("Enter")
  const waits = other.page.getByText("You’re on the waitlist. We’ll write to other@example.com when")
  await waits.waitFor()
  expect(await waits.evaluate((message) => message === document.activeElement)).toBe(true)
  await other.button("Use another address").click()
  await other.page.getByLabel(/code by email/).waitFor()
  await other.finish(/status of 403.* \/api\/sign-in$/)

  await owner.page.getByRole("link", { name: "Settings" }).click()
  await owner.page.getByRole("button", { name: "Invite people 2 waiting" }).click()
  await owner.button("Remove other@example.com").click()
  await owner.button(/^Remove for good/).click()
  await owner.page.getByRole("button", { name: "Invite people 1 waiting" }).waitFor()
  await owner.button("Invite friend@example.com").click()
  await owner.button("Copy link").click()
  await owner.see("Copied")
  const link = await owner.page.evaluate(() => navigator.clipboard.readText())
  await friend.signIn(link)
  await friend.heading("Save your recovery key")
  await owner.finish()
  await friend.finish(/status of 403.* \/auth\/callback$/)
}, 20_000)

test("should forget the key when signing out, and keep it when the sign-in only expired", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  const key = await visitor.setUp()
  await (await visitor.dictation())(5)

  await visitor.context.clearCookies()
  await page.getByRole("link", { name: "Settings" }).click()
  await visitor.heading("Your sign-in ended")
  await page.getByRole("link", { name: "Sign in with Google" }).click()
  await visitor.heading("Settings")
  expect(await visitor.storedKeys()).toHaveLength(1)

  await visitor.button(/^Sign out/).click()
  await visitor.heading("Sign in")
  expect(await visitor.storedKeys()).toEqual([])
  expect((await visitor.context.cookies()).map(({ name }) => name)).not.toContain("sooth_session")
  await visitor.signIn()
  await visitor.unlock(key)
  await visitor.notNow()
  await visitor.see("ZEBRA5")
  await visitor.finish(/status of 401/)
}, 20_000)

test("should forget the key when signing out after the sign-in expired", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  await visitor.setUp()
  // A request that is still on its way would find out before they do.
  await visitor.page.goto("/app/settings", { waitUntil: "networkidle" })
  await visitor.context.clearCookies()
  await visitor.button(/^Sign out/).click()
  await visitor.heading("Sign in")
  expect(await visitor.storedKeys()).toEqual([])
  await visitor.finish(/status of 401/)
}, 20_000)

test("should start over with the other account when it signed in in the same browser", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page, context } = visitor
  await visitor.setUp()
  const email = "friend@example.com"
  await server.request("POST", "/api/invites", await visitor.cookie(), { email })
  const start = (await (
    await server.request("POST", "/api/device/start", null, { name: "Mac", kind: "mac" })
  ).json()) as DeviceStart
  const settings = await context.newPage()
  await settings.goto("/app/settings")
  await settings.getByText("Get the app").waitFor()
  await page.goto(`/app/device?code=${start.userCode}`)
  await visitor.see("It will act as owner@example.com")

  server.workOs.account = email
  await (await context.newPage()).goto("/login")
  const friendCookie = await visitor.cookie()
  await visitor.button("Allow").click()
  await visitor.see("It will act as friend@example.com")
  const poll = await server.request("POST", "/api/device/poll", null, { deviceCode: start.deviceCode })
  expect(await poll.json()).toEqual({ status: "pending" })

  // Signing out of the owner's page forgets the owner's key and leaves the friend signed in.
  expect(await visitor.storedKeys()).toHaveLength(1)
  await settings.getByRole("button", { name: "Sign out" }).click()
  await settings.getByRole("heading", { name: "Save your recovery key" }).waitFor()
  expect(await visitor.storedKeys()).toEqual([])
  expect(await visitor.cookie()).toBe(friendCookie)
  await visitor.finish(/status of 409/)
}, 20_000)

test("should make no key for another account than the one it is shown to", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  await visitor.signIn()
  const unused = await visitor.readKey()
  await visitor.button("I’ve saved it").click()
  const email = "friend@example.com"
  await server.request("POST", "/api/invites", await visitor.cookie(), { email })
  server.workOs.account = email
  await (await visitor.context.newPage()).goto("/login")

  await visitor.page.getByLabel(/last four characters/i).fill(unused.slice(-4))
  await visitor.button("Continue").click()
  await visitor.heading("Save your recovery key")
  await visitor.see("Signed in as friend@example.com")
  expect(await visitor.readKey()).not.toBe(unused)
  const me = (await (await server.request("GET", "/api/me", await visitor.cookie())).json()) as Me
  expect(me).toMatchObject({ email, publicKey: null })
  await visitor.finish(/status of 409/)
}, 20_000)

test("should show takes in order when an earlier one is saved later, and open the one that is pressed", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  await visitor.setUp()
  const dictate = await visitor.dictation()
  await dictate(1)
  const early = await server.openTake(await server.pairDevice(await visitor.cookie()), { takeId: newTakeId() })
  await early.waitFor("ready")
  await dictate(3)
  await visitor.see("ZEBRA3")
  early.sendAudio(speak(2))
  early.send({ type: "finish", bytes: speak(2).length })
  await visitor.see("ZEBRA2")
  server.openRouter.answer = () => completion("Something else.")
  await dictate(4)
  await visitor.see("Something else.")
  expect(await page.locator(".take").allInnerTexts()).toEqual(
    ["Something else.", "ZEBRA3", "ZEBRA2", "ZEBRA1"].map((text) => expect.stringContaining(text)),
  )

  await page.getByRole("searchbox").fill("zebra1")
  await page.locator(".held", { hasText: "ZEBRA1" }).waitFor()
  await visitor.button("Stop searching").click()
  const [stone, row] = [page.locator(".held"), page.locator(".take", { hasText: "ZEBRA2" })]
  await row.click()
  await stone.getByText("ZEBRA2").first().waitFor()
  // One is always open, so another press on it changes nothing.
  await row.click()
  await stone.getByText("ZEBRA2").first().waitFor()
  await page.locator(".take").first().click()
  await stone.locator("del", { hasText: "zebra4" }).waitFor()

  await page.locator("h1").focus()
  await page.keyboard.press("/")
  await page.keyboard.type("zebra")
  await page.locator("mark").first().waitFor()
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await stone.getByText("ZEBRA2").first().waitFor()
  await page.keyboard.press("ArrowUp")
  await stone.getByText("ZEBRA3").first().waitFor()
  await page.keyboard.press("Enter")
  expect(await stone.evaluate((stone) => stone === document.activeElement)).toBe(true)
  await stone.getByText("ZEBRA3").first().waitFor()
  await page.keyboard.press("/")
  await page.keyboard.press("Escape")
  await visitor.see("Something else.")

  // Without room beside it, a text opens where it is in the list, and nothing is open before that.
  await page.setViewportSize({ width: 390, height: 780 })
  await stone.waitFor({ state: "detached" })
  expect(await page.locator(".take").allInnerTexts()).toEqual(
    ["Something else.", "ZEBRA3", "ZEBRA2", "ZEBRA1"].map((text) => expect.stringContaining(text)),
  )
  const entry = page.locator(".entry").nth(2)
  await row.click()
  await entry.getByText("ZEBRA2").first().waitFor()
  await entry.getByRole("button", { name: "Copy" }).waitFor()
  // A finger on the text moves the list.
  await page.setViewportSize({ width: 390, height: 400 })
  await stone.locator(".written").hover()
  await page.mouse.wheel(0, 60)
  await page.waitForFunction(() => document.querySelector(".list")!.scrollTop > 0)
  await page.setViewportSize({ width: 390, height: 780 })
  // Only one is open.
  await page.locator(".take", { hasText: "ZEBRA1" }).click()
  await page.locator(".entry .held", { hasText: "ZEBRA1" }).waitFor()
  await visitor.still()
  expect(await stone.count()).toBe(1)
  // A tap on the text closes it. Whoever opens it with a key goes on in it, and back to its row.
  await stone.locator(".written").click()
  await stone.waitFor({ state: "detached" })
  await row.press("Enter")
  await stone.waitFor()
  expect(await stone.evaluate((stone) => stone === document.activeElement)).toBe(true)
  await page.keyboard.press("Escape")
  await stone.waitFor({ state: "detached" })
  expect(await row.evaluate((row) => row === document.activeElement)).toBe(true)
  // One that is being read stays open when there is a newer one.
  await row.click()
  server.openRouter.answer = () => completion("One more.")
  await dictate(5)
  await visitor.see("One more.")
  await stone.getByText("ZEBRA2").first().waitFor()
  await page.getByRole("link", { name: "Words" }).click()
  await page.getByRole("link", { name: "Search" }).click()
  await page.locator("input[type=search]:focus").waitFor()
  await page.keyboard.type("zebra3")
  await visitor.see("1 found")
  await stone.waitFor({ state: "detached" })
  await visitor.finish()
}, 20_000)

test("should have one stone, which goes to whatever was tapped last", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  await visitor.setUp()
  const dictate = await visitor.dictation()
  for (const word of [20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 1, 2, 3, 4]) await dictate(word)
  await page.setViewportSize({ width: 390, height: 780 })
  await page.reload()
  await visitor.see("ZEBRA4")
  /** Presses those rows, with so many frames in between, and tells where the stone was in every frame until it is still. */
  const tap = (rows: number[], frames: number) =>
    page.evaluate(
      async ([rows, frames]) => {
        const frame = () => new Promise(requestAnimationFrame)
        const seen: { stones: number; middle: number }[] = []
        const look = async () => {
          await frame()
          const stones = document.querySelectorAll("path.stone")
          const { top, height } = stones[0]!.getBoundingClientRect()
          seen.push({ stones: stones.length, middle: top + height / 2 })
        }
        for (const row of rows) {
          document.querySelectorAll<HTMLElement>(".take")[row]!.click()
          for (let i = 0; i < frames; i++) await look()
        }
        while (document.querySelector<HTMLElement>(".held")!.style.opacity) await look()
        return seen
      },
      [rows, frames] as const,
    )
  const isOn = async (text: string) => {
    expect(await page.locator(".held").count()).toBe(1)
    expect(await page.locator(".held .written").innerText()).toContain(text)
    const [stone, held] = await Promise.all(["path.stone", ".held"].map((it) => page.locator(it).boundingBox()))
    for (const side of ["x", "y", "width", "height"] as const) {
      expect(Math.abs(stone![side] - held![side])).toBeLessThan(2)
    }
  }

  await tap([0], 1)
  await isOn("ZEBRA4")
  const seen = await tap([3], 1)
  await isOn("ZEBRA1")
  expect(new Set(seen.map(({ stones }) => stones))).toEqual(new Set([1]))
  // It has been in between.
  const [from, to] = [seen[0]!.middle, seen.at(-1)!.middle]
  expect(seen.filter(({ middle }) => middle > from + 20 && middle < to - 20).length).toBeGreaterThan(2)

  expect(new Set((await tap([0, 2, 1, 3, 1], 3)).map(({ stones }) => stones))).toEqual(new Set([1]))
  await isOn("ZEBRA3")

  await page.emulateMedia({ reducedMotion: "reduce" })
  expect((await tap([2], 1)).length).toBe(1)
  await isOn("ZEBRA2")

  // It goes along when there is room beside the list, and back into it.
  await page.setViewportSize({ width: 1280, height: 780 })
  await page.locator(".column .held", { hasText: "ZEBRA2" }).waitFor()
  await tap([3], 1)
  await page.locator(".column .held", { hasText: "ZEBRA1" }).waitFor()
  await tap([2], 1)
  await page.setViewportSize({ width: 390, height: 780 })
  await page.locator(".entry .held").waitFor()
  await isOn("ZEBRA2")
  const [held, next] = [page.locator(".held"), page.locator(".take").nth(3)]
  const { y, height } = (await held.boundingBox())!
  expect((await next.boundingBox())!.y).toBeGreaterThanOrEqual(y + height - 1)

  // The finger stays on what it tapped while the one above it closes.
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.setViewportSize({ width: 390, height: 640 })
  await tap([5], 1)
  await page.locator(".list").evaluate((list) => (list.scrollTop = 180))
  const lower = page.locator(".take").nth(6)
  const before = (await lower.boundingBox())!.y
  await tap([6], 1)
  expect(Math.abs((await lower.boundingBox())!.y - before)).toBeLessThan(2)
  await visitor.finish()
}, 20_000)

test("should choose several words by holding one, and remove them together", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  const settings = await visitor.settings(await visitor.setUp())
  await settings.changeWords({ add: ["Threa", "Bun", "Rust", "Kotlin"] })
  await page.goto("/app/words")
  await page.getByLabel("Add a name or term").fill("Zig")
  const { x, y } = (await page.getByText("Bun").boundingBox())!
  await page.mouse.move(x + 4, y + 4)
  await page.mouse.down()
  await visitor.see("1 selected")
  await page.mouse.up()
  await page.getByRole("checkbox", { name: "Kotlin" }).click()
  await visitor.button("Remove 2 words").click()
  await visitor.see("Remove 2 words?")
  await visitor.button("Remove 2 words for good").click()
  expect(await page.getByLabel("Add a name or term").inputValue()).toBe("Zig")
  expect(await page.locator(".words li").allInnerTexts()).toEqual(["Threa", "Rust"])

  await visitor.button("Remove Rust").click({ modifiers: ["Shift"] })
  await visitor.see("1 selected")
  await page.keyboard.press("Escape")
  await visitor.button("Remove Rust").waitFor()
  await visitor.finish()
}, 20_000)

test("should save a snippet and show its text wherever its phrase was said", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  const settings = await visitor.settings(await visitor.setUp())
  await settings.changeWords({ add: ["Threa"] })
  await page.getByRole("link", { name: "Words" }).click()
  const [phrase, text] = [page.getByLabel("When you say"), page.getByLabel("Sooth writes")]
  await visitor.button(/^Add a snippet/).click()
  await phrase.fill("Paste here.")
  await visitor.button("Save").click()
  await visitor.see("“Paste here” already pastes what you’ve copied.")
  await phrase.fill("zebra1")
  await page.keyboard.press("Enter")
  await visitor.see("Write the text it stands for.")
  await text.fill("ada@example.com\nor call me")
  await visitor.button("Save").click()
  await phrase.waitFor({ state: "detached" })
  const snippet = page.getByLabel("Snippets").locator(".row").filter({ hasNotText: "Add a snippet" })
  expect(await snippet.innerText()).toBe("zebra1\nada@example.com or call me")

  await snippet.click()
  await phrase.fill("ZEBRA2")
  await text.fill("ada@example.com")
  await visitor.button("Save").click()
  await phrase.waitFor({ state: "detached" })
  expect(await snippet.innerText()).toBe("ZEBRA2\nada@example.com")
  for (const sent of visitor.sent) expect(sent).not.toContain("ada@example.com")

  // What was typed is still there when it can't be saved.
  await visitor.context.setOffline(true)
  await snippet.click()
  await phrase.fill("another one")
  await visitor.button("Save").click()
  await visitor.see("Can’t reach Sooth.")
  expect(await phrase.inputValue()).toBe("another one")
  await visitor.context.setOffline(false)
  await visitor.button("Close without saving").click()
  await snippet.filter({ hasText: "ZEBRA2" }).waitFor()

  // An answer that comes late leaves alone what someone writes by then.
  const { promise: answers, resolve: answer } = Promise.withResolvers<void>()
  const isWrite = (request: { method(): string }) => request.method() !== "GET"
  await page.route("**/api/**", async (route) => {
    if (isWrite(route.request())) await answers
    await route.continue()
  })
  await snippet.click()
  await visitor.button("Save").click()
  await visitor.button(/^Add a snippet/).click()
  await phrase.fill("half")
  const saved = page.waitForResponse((response) => isWrite(response.request()))
  answer()
  await saved
  await page.keyboard.type(" way")
  await page.waitForTimeout(200)
  await page.keyboard.type(" there")
  expect(await phrase.inputValue()).toBe("half way there")
  await visitor.button("Close without saving").click()

  server.openRouter.answer = () => completion("Write to ⟦ZEBRA2⟧ and ⟦paste here⟧.")
  const audio = speak(1, 2)
  const token = await server.pairDevice(await visitor.cookie())
  const phrases = ["ZEBRA2", "paste here"]
  const take = await server.openTake(token, { takeId: newTakeId(), phrases, settings: FAKE_PROVIDER })
  take.sendAudio(audio)
  take.send({ type: "finish", bytes: audio.length })
  await take.waitFor("saved")
  await page.getByRole("link", { name: "History" }).click()
  await visitor.see("Write to ada@example.com")
  await page.getByRole("searchbox").fill("ada@")
  await page.locator(".take mark").waitFor()

  await page.getByRole("link", { name: "Words" }).click()
  await snippet.click()
  await visitor.button("Remove").click()
  await visitor.button("Remove this for good").click()
  await snippet.waitFor({ state: "detached" })
  expect(await page.locator(".words li").allInnerTexts()).toEqual(["Threa"])
  await page.getByRole("link", { name: "History" }).click()
  await visitor.see("Write to ZEBRA2")
  await visitor.finish(/ERR_INTERNET_DISCONNECTED/)
}, 20_000)

test("should say there is no room for more than 100 words", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  const key = await visitor.setUp()
  await (await visitor.settings(key)).changeWords({ add: Array.from({ length: 100 }, (_, i) => `word ${i}`) })
  await page.goto("/app/words")
  await page.getByLabel("Add a name or term").fill("Kubernetes")
  await visitor.button("Add").click()
  await visitor.see("There’s room for 100 words, and this is 1 too many.")
  expect(await page.locator(".words li").count()).toBe(100)
  await visitor.finish()

  const narrow = await Visitor.open(server)
  await narrow.page.setViewportSize({ width: 320, height: 640 })
  await narrow.signIn("/app/words")
  await narrow.unlock(key)
  await narrow.notNow()
  const [field, button] = [narrow.page.getByLabel("Add a name or term"), narrow.button("Add")]
  const middle = async (locator: Locator) => {
    const { y, height } = (await locator.boundingBox())!
    return y + height / 2
  }
  expect(await middle(field)).toBe(await middle(button))
  await narrow.finish()
}, 20_000)

test("should cache hashed files for good, never the page, and answer unknown paths with a 404 page", async () => {
  const server = startServer()
  const home = await server.request("GET", "/", null)
  expect(home.headers.get("cache-control")).toBe("no-store")
  const script = (await home.text()).match(/src="(\/[^"]+\.js)"/)![1]!
  expect((await server.request("GET", script, null)).headers.get("cache-control")).toContain("immutable")

  const visitor = await Visitor.open(server)
  for (const path of ["/index", "/settings"]) expect((await server.request("GET", path, null)).status).toBe(404)
  expect((await visitor.page.goto("/nowhere"))!.status()).toBe(404)
  await visitor.heading("There’s nothing here")
  await visitor.finish(/status of 404.* \/nowhere$/)
})

test("should let anyone sign up for a free hour a month, and delete the account again", async () => {
  const server = startServer({ FREE_MONTHLY_USD: "20" })
  const owner = await Visitor.open(server)
  await owner.setUp()
  server.workOs.account = "stranger@example.com"
  const stranger = await Visitor.open(server)
  const { page } = stranger
  await stranger.setUp()
  await (await stranger.dictation())(...range(1, 600))
  await page.goto("/app/settings")
  await stranger.see("You’ve used 1 of your 60 free minutes this month.")

  await page.getByRole("link", { name: "Delete account" }).click()
  await stranger.see("You’re signed in as stranger@example.com.")
  await stranger.button("Delete my account").click()
  await stranger.button("Delete it all for good").click()
  await stranger.heading("Your account is deleted")
  expect(await stranger.storedKeys()).toEqual([])
  expect(server.blobs()).toEqual([])
  await page.reload()
  await stranger.see("Sign in to the account first. Then you can delete it here.")
  await stranger.finish()

  await owner.page.goto("/app/usage")
  await owner.see("Deleted accounts")
  await owner.finish()
}, 20_000)

test("should show an owner what everyone used, and anyone else their own", async () => {
  const server = startServer()
  const owner = await Visitor.open(server)
  await owner.setUp()
  await (await owner.dictation())(1)
  const email = "friend@example.com"
  await server.request("POST", "/api/invites", await owner.cookie(), { email })
  server.workOs.account = email
  const friend = await Visitor.open(server)
  await friend.setUp()
  const dictate = await friend.dictation()
  await dictate(...range(1, 600))
  await dictate(...range(601, 1200))

  const people = ({ page }: Visitor) => page.locator("section h2").allInnerTexts()
  await owner.page.getByRole("link", { name: "Settings" }).click()
  await owner.page.getByRole("link", { name: "Usage" }).click()
  await owner.see(/^2 recordings, 2 minutes, \$0.0\d$/)
  await owner.see("1 recording, 1 second, 1 word, under $0.01")
  await owner.see("Tidy-up, 15 tokens")
  await owner.see(/^\$0.0\d in all.$/)
  expect(await people(owner)).toEqual([email, OWNER])
  await owner.page.getByRole("link", { name: "Earlier" }).click()
  await owner.see("Nothing was used this month.")
  await owner.page.getByRole("link", { name: "Later" }).click()
  await owner.see("2 recordings, 2 minutes")
  await owner.finish()

  await friend.page.goto("/app/settings")
  await friend.see(/^You’ve said 1,200 words\. Not typing them saved you \d\d to \d\d minutes\.$/)
  await friend.page.goto("/app/usage")
  await friend.see("2 recordings, 2 minutes, 1,200 words")
  await friend.see(/^Not typing them saved you \d\d to \d\d minutes, as people type/)
  expect(await people(friend)).toEqual([email])
  await friend.finish()
}, 20_000)

test("should tell anyone who can see what, before they sign in", async () => {
  const visitor = await Visitor.open(startServer())
  const { page } = visitor
  await page.goto("/")
  await page.getByRole("link", { name: "Privacy policy" }).click()
  await visitor.heading("Privacy policy")
  const menu = page.getByRole("navigation", { name: "Website" })
  expect((await page.reload())!.status()).toBe(200)
  await menu.getByRole("link", { name: "Privacy" }).click()
  await visitor.heading("Who can see what")
  await page.reload()
  await visitor.heading("Only you")
  await visitor.see("This website")
  await page.getByRole("link", { name: "See what was counted for you" }).click()
  await page.getByRole("link", { name: "Sign in with Google" }).click()
  await visitor.saveKey()
  await visitor.notNow()
  await visitor.see("Nothing was used this month.")
  await visitor.finish()
}, 20_000)

test("should keep the website there for someone who is signed in", async () => {
  const visitor = await Visitor.open(startServer())
  const { page } = visitor
  await page.goto("/")
  await page.getByRole("link", { name: "Sign in" }).click()
  await page.getByRole("link", { name: "Sign in with Google" }).click()
  await visitor.saveKey()
  await visitor.notNow()
  await page.getByRole("link", { name: "Settings" }).click()
  await page.getByRole("link", { name: "Sooth’s website" }).click()
  await visitor.heading("Transcription with a cute rock")
  expect(await page.getByRole("link", { name: "Join the waitlist" }).count()).toBe(0)
  expect((await page.reload())!.status()).toBe(200)
  // The app has taken over from the page as it was written out.
  await page.locator(".over").waitFor({ state: "attached" })
  await page.keyboard.press("Tab")
  await page.keyboard.press("Enter")
  await page.keyboard.press("Tab")
  expect(await page.evaluate(() => document.activeElement!.textContent)).toBe("Get Sooth")
  await page.getByRole("link", { name: "Open Sooth" }).click()
  await visitor.heading("What you say will show up here")
  expect(new URL(page.url()).pathname).toBe("/app")
  await visitor.finish()
}, 20_000)

test("should offer the app for the computer that someone is on first, before they sign in", async () => {
  const server = startServer()
  const files = "https://github.com/kristofferremback/sooth/releases/latest/download"
  for (const [system, name] of [
    ["Macintosh; Intel Mac OS X 10_15_7", "Mac"],
    ["X11; Linux x86_64", "Linux"],
    ["Linux; Android 17", "Android"],
  ] as const) {
    const visitor = await Visitor.open(server, `Mozilla/5.0 (${system}) AppleWebKit/537.36 Chrome/150.0.0.0`)
    const { page } = visitor
    await page.goto("/")
    await page.getByRole("link", { name: "Get Sooth" }).click()
    await visitor.heading("Get Sooth")
    expect((await page.reload())!.status()).toBe(200)
    await page.getByRole("heading", { level: 2 }).first().waitFor()
    expect(await page.getByRole("heading", { level: 2 }).first().innerText()).toBe(name)
    const linux = page.getByRole("link", { name: "Download for Linux" })
    expect(await linux.getAttribute("href")).toBe(`${files}/sooth.deb`)
    expect(await linux.getAttribute("class")).toBe(name === "Linux" ? "primary" : "tool")
    expect(await page.getByRole("link", { name: "download it for Mac" }).getAttribute("href")).toBe(`${files}/sooth.dmg`)
    const copy = page.getByRole("button", { name: "Copy command" })
    expect(await copy.getAttribute("class")).toBe(name === "Mac" ? "primary" : "tool")
    await visitor.see("curl -fsSL https://sooth.seer.build/install.sh | sh")
    await page.getByRole("link", { name: "How to run them" }).click()
    await visitor.heading("Run your own models")
    await visitor.see("curl -fsSL https://sooth.seer.build/gateway.sh | sh")
    await visitor.finish()
  }
}, 20_000)

test("should tell whoever runs no scripts the same, as a page and as Markdown", async () => {
  const server = startServer()
  const get = (path: string, accept = "*/*") => server.request("GET", path, null, undefined, { accept })
  const text = async (path: string, type: string, accept?: string) => {
    const res = await get(path, accept)
    const charset = type.startsWith("text/") ? ";charset=utf-8" : ""
    expect([path, res.status, res.headers.get("content-type")]).toEqual([path, 200, type + charset])
    return res.text()
  }
  const sitemap = await text("/sitemap.xml", "application/xml")
  const paths = [...sitemap.matchAll(/<loc>https:\/\/sooth\.seer\.build(.+?)<\/loc>/g)].map(([, path]) => path!)
  expect(paths).toEqual(["/", "/download", "/own-models", "/transparency", "/privacy"])
  const context = await browser.newContext({ baseURL: server.baseUrl, javaScriptEnabled: false })
  const page = await context.newPage()
  const about = (name: string) => page.locator(`meta[name=${name}]`)
  const descriptions = new Set<string | null>()
  for (const path of paths) {
    await page.goto(path)
    const title = await page.getByRole("heading", { level: 1 }).innerText()
    expect(await page.title()).toBe(`${title} – Sooth`)
    descriptions.add(await about("description").getAttribute("content"))
    expect(await page.locator("link[rel=canonical]").getAttribute("href")).toBe(`https://sooth.seer.build${path}`)
    expect(await about("robots").count()).toBe(0)
    const menu = page.getByRole("navigation", { name: "Website" }).getByRole("link")
    expect(await menu.allInnerTexts()).toEqual(["Download", "Own models", "Privacy"])
    if (path === "/") continue
    const markdown = await text(path, "text/markdown", "text/markdown, text/html;q=0.9")
    expect(markdown).toStartWith(`# ${title}\n`)
    expect(markdown).not.toMatch(/\]\(\/|Copy/)
    expect(await text(`${path}.md`, "text/markdown")).toBe(markdown)
  }
  expect(descriptions.size).toBe(paths.length)
  await page.goto("/app")
  expect(await about("robots").getAttribute("content")).toBe("noindex")
  await context.close()

  const overview = await text("/llms.txt", "text/plain")
  expect(await text("/", "text/markdown", "text/markdown")).toBe(overview)
  for (const [, path] of overview.matchAll(/\(https:\/\/sooth\.seer\.build(.+?)\)/g)) await text(path!, "text/markdown")
  expect((await get("/")).headers.get("link")).toContain('</llms.txt>; rel="describedby"')
  expect((await get("/")).headers.get("vary")).toContain("accept")
  expect(await text("/robots.txt", "text/plain")).toContain("Sitemap: https://sooth.seer.build/sitemap.xml")
  for (const path of ["/install.sh", "/gateway.sh"]) expect(await text(path, "text/plain")).toStartWith("#!/bin/sh")

  const { skills } = (await (await get("/.well-known/agent-skills/index.json")).json()) as {
    skills: { url: string; digest: string }[]
  }
  for (const { url, digest } of skills) {
    const skill = await text(url, "text/markdown")
    expect(digest).toBe(`sha256:${new Bun.CryptoHasher("sha256").update(skill).digest("hex")}`)
  }
  expect((await server.request("HEAD", "/own-models", null)).status).toBe(200)
})

test("should move nothing that is there when the rest arrives", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  const key = await visitor.setUp()
  const dictate = await visitor.dictation()
  for (let word = 1; word < 7; word++) await dictate(...range(word, word + 6))
  await (await visitor.settings(key)).changeWords({ add: ["Threa", "Seer"] })
  // The first one to look counts the words.
  await page.goto("/app/usage")
  await visitor.see(/42 words/)
  await page.waitForLoadState("networkidle")

  // Each after the one before it, and the font at once, as it is from the second page on.
  const waits = ["/api/me", "/api/pieces", "/api/recordings", "/api/devices", "/api/passkeys"]
  await visitor.context.route(/\/api\//, async (route) => {
    const { pathname } = new URL(route.request().url())
    await Bun.sleep(100 + 100 * waits.findIndex((path) => pathname.startsWith(path)))
    await route.continue().catch(() => {})
  })
  await visitor.context.addInitScript(() => {
    const moved: string[] = []
    Object.assign(window, { moved })
    new PerformanceObserver((list) => {
      for (const { sources } of list.getEntries() as (PerformanceEntry & { sources: { node?: Node }[] })[]) {
        moved.push(...sources.map(({ node }) => node?.textContent ?? "?"))
      }
    }).observe({ type: "layout-shift", buffered: true })
  })
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    for (const path of ["/app", "/app/words", "/app/settings", "/app/usage", "/", "/download"]) {
      await page.goto(path)
      await Bun.sleep(1_200)
      expect({ width, path, moved: await page.evaluate("moved") }).toEqual({ width, path, moved: [] })
    }
  }
  await visitor.finish()
  await server.stop()
}, 40_000)
