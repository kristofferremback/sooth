import { afterAll, beforeAll, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { createRecoveryKey } from "@sooth/crypto"
import type { DeviceStart, Me } from "@sooth/protocol"
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core"
import { completion, newTakeId, OWNER, said, speak, TestServer } from "../../server/test/harness"
import { buildDist, readWeb, serveWeb, type WebFiles } from "../build"

const WAIT_MS = 5_000
let browser: Browser
let files: WebFiles
beforeAll(async () => {
  await buildDist()
  ;[browser, files] = await Promise.all([chromium.launch({ channel: "chrome" }), readWeb()])
}, 20_000)
afterAll(() => browser.close())

const startServer = () => new TestServer({ web: serveWeb(() => files) })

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

  static async open(server: TestServer): Promise<Visitor> {
    const context = await browser.newContext({ baseURL: server.baseUrl })
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
    context.setDefaultTimeout(WAIT_MS)
    return new Visitor(server, context, await context.newPage())
  }

  button = (name: string | RegExp) => this.page.getByRole("button", { name, exact: true })
  see = (text: string | RegExp) => this.page.getByText(text).first().waitFor()
  heading = (name: string | RegExp) => this.page.getByRole("heading", { name }).waitFor()

  async signIn(path = "/"): Promise<void> {
    await this.page.goto(path)
    await this.page.getByRole("link", { name: "Sign in with Google" }).click()
  }

  /** Signs in for the first time and saves the key. */
  async setUp(): Promise<string> {
    await this.signIn()
    return this.saveKey()
  }

  async saveKey(): Promise<string> {
    const key = await this.readKey()
    await this.page.getByLabel(/last four characters/).fill(key.slice(-4))
    await this.button("Continue").click()
    await this.heading("Your takes will show up here")
    return key
  }

  async readKey(): Promise<string> {
    const text = await this.page.getByLabel("Recovery key", { exact: true }).innerText()
    return text.trim().split(/\s+/).join("-")
  }

  async unlock(key: string): Promise<void> {
    await this.page.getByLabel("Recovery key").fill(key)
    await this.button("Open my takes").click()
  }

  async cookie(): Promise<string> {
    const session = (await this.context.cookies()).find(({ name }) => name === "sooth_session")!
    return `sooth_session=${session.value}`
  }

  /** A device that dictates through the take socket. Returns the take's id. */
  async dictation(): Promise<(...words: number[]) => Promise<string>> {
    const cookie = await this.cookie()
    await this.server.request("PATCH", "/api/settings", cookie, { transcriptionModel: "deepgram/nova-3" })
    const token = await this.server.pairDevice(cookie)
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

  storedKeys(): Promise<{ id: string; extractable: boolean }[]> {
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
              resolve(ids.result.map((id, i) => ({ id: String(id), extractable: keys.result[i].extractable })))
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

  await page.getByLabel(/last four characters/).fill("UUUU")
  await visitor.button("Continue").click()
  await visitor.see("That doesn’t match the end of the key")
  const me = async () => (await (await server.request("GET", "/api/me", await visitor.cookie())).json()) as Me
  expect((await me()).publicKey).toBeNull()

  await page.getByLabel(/last four characters/).fill(key.slice(-4).toLowerCase())
  await visitor.button("Continue").click()
  await visitor.heading("Your takes will show up here")
  expect(await visitor.storedKeys()).toEqual([{ id: (await me()).id, extractable: false }])

  const bare = key.replaceAll("-", "")
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))
  for (const text of [stored, ...visitor.sent]) {
    expect(text.replaceAll("-", "")).not.toContain(bare)
    // Not even the four characters that were typed back.
    expect(text).not.toContain(key.slice(-9))
  }
  expect(stored).toBe("[{},{}]")

  const dictate = await visitor.dictation()
  // New takes turn up when someone comes back to the window.
  const comeBack = () => page.evaluate(() => void window.dispatchEvent(new Event("focus")))
  await dictate(1, 2)
  await comeBack()
  await visitor.see("ZEBRA1 ZEBRA2")
  await dictate(3)
  await comeBack()
  await comeBack()
  await visitor.see("ZEBRA3")
  const newestFirst = [expect.stringContaining("ZEBRA3"), expect.stringContaining("ZEBRA1 ZEBRA2")]
  expect(await page.locator("article").allInnerTexts()).toEqual(newestFirst)
  await page.reload()
  await visitor.see("ZEBRA1 ZEBRA2")
  expect(await page.locator("article").allInnerTexts()).toEqual(newestFirst)
  await visitor.finish()
}, 20_000)

test("should open takes in another browser with the right key only", async () => {
  const server = startServer()
  const first = await Visitor.open(server)
  const key = await first.setUp()
  await (await first.dictation())(7)

  const second = await Visitor.open(server)
  await second.signIn()
  await second.heading("Enter your recovery key")
  await second.unlock(await createRecoveryKey())
  await second.see("That key is for another account")
  await second.unlock(key.slice(0, -1))
  await second.see("That isn’t a whole recovery key")
  expect(await second.storedKeys()).toEqual([])

  await second.page.getByRole("link", { name: "Words" }).click()
  await second.heading("Words")
  await second.page.goBack()
  await second.unlock(key.toLowerCase())
  await second.see("ZEBRA7")
  await second.page.reload()
  await second.see("ZEBRA7")
  await first.finish()
  await second.finish()
}, 20_000)

test("should send someone to the existing key when another window made one first", async () => {
  const server = startServer()
  const late = await Visitor.open(server)
  await late.signIn()
  const unused = await late.readKey()
  const first = await Visitor.open(server)
  const key = await first.setUp()

  await late.page.getByLabel(/last four characters/).fill(unused.slice(-4))
  await late.button("Continue").click()
  await late.see("A key was already made for this account")
  await late.unlock(key)
  await late.heading("Your takes will show up here")
  await late.finish(/status of 409/)
  await first.finish()
}, 20_000)

test("should show, copy, play and delete a take as written and as said", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  await visitor.setUp()
  const dictate = await visitor.dictation()
  await dictate(9)
  server.openRouter.answer = () => completion("Zebra1, zebra3!")
  await dictate(1, 2, 3)
  await page.reload()
  const text = page.locator(".latest .text")
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText())

  await visitor.see("Zebra1, zebra3!")
  await visitor.button("Copy").click()
  await visitor.see("Copied")
  expect(await clipboard()).toBe("Zebra1, zebra3!")

  await visitor.button("Said").click()
  await page.locator("del", { hasText: "zebra2" }).waitFor()
  expect(await page.locator("del").allInnerTexts()).toEqual(["zebra2"])
  expect(await text.innerText()).toMatch(/^zebra1 zebra2 zebra3$/)
  await visitor.see("Copy")
  await visitor.button("Copy").click()
  await visitor.see("Copied")
  expect(await clipboard()).toBe(said(1, 2, 3))
  await visitor.button("Written").click()
  await page.locator("del").waitFor({ state: "hidden" })

  await visitor.button("Play").click()
  await page.waitForFunction(() => (document.querySelector("audio")?.currentTime ?? 0) > 0)

  await visitor.button("Delete").click()
  await visitor.button("Delete for good").click()
  await visitor.see("Deleted")
  await page.locator(".latest", { hasText: "ZEBRA9" }).waitFor()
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
  const others = Array.from({ length: 52 }, (_, i) => i + 1).values()
  const work = async () => {
    for (const word of others) await dictate(word)
  }
  await Promise.all([work(), work(), work()])

  // The newest one arrives damaged.
  await page.route("**/api/recordings?*", async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    if (!route.request().url().includes("before")) body.recordings[0].payload = btoa("x".repeat(80))
    await route.fulfill({ response, json: body })
  })
  await page.reload()
  await visitor.see("This take can’t be opened with your key")
  expect(await page.locator("article").count()).toBe(50)

  await page.getByRole("searchbox").fill("zebra999")
  await visitor.see("1 take found")
  expect(await page.locator("article").allInnerTexts()).toEqual([expect.stringContaining("ZEBRA999")])
  await page.getByRole("searchbox").fill("okapi")
  await visitor.see("Nothing found")

  await page.getByRole("searchbox").fill("")
  await page.reload()
  await visitor.see("This take can’t be opened with your key")
  await page.keyboard.press("End")
  await page.waitForFunction(() => document.querySelectorAll("article").length === 53)
  await visitor.finish()
}, 30_000)

test("should keep words and settings after a reload, and put back what couldn't be saved", async () => {
  const server = startServer()
  const visitor = await Visitor.open(server)
  const { page } = visitor
  await visitor.setUp()
  await page.getByRole("link", { name: "Words" }).click()
  expect(await page.evaluate(() => document.activeElement!.textContent)).toBe("Words")
  await page.getByLabel(/Add words/).fill("Threa, getUserById\nKristianstad,threa")
  await page.keyboard.press("Enter")
  await visitor.button("Remove getUserById").click()
  await visitor.button("Undo").click()
  await visitor.button("Remove Kristianstad").click()
  const saved = async () =>
    ((await (await server.request("GET", "/api/me", await visitor.cookie())).json()) as Me).settings
  while ((await saved()).words.join() !== "threa,getUserById") await Bun.sleep(20)
  await page.reload()
  await visitor.button("Remove getUserById").waitFor()
  expect(await page.locator(".words li button").allInnerTexts()).toEqual(["threa", "getUserById"])

  await page.getByRole("link", { name: "Settings" }).click()
  await page.getByRole("radio", { name: /^Light/ }).check()
  await visitor.see("Saved")
  await page.reload()
  expect(await page.getByRole("radio", { name: /^Light/ }).isChecked()).toBe(true)

  await visitor.context.setOffline(true)
  await page.getByRole("radio", { name: /^Off/ }).click()
  await visitor.see("That wasn’t saved. Can’t reach Sooth.")
  expect(await page.getByRole("radio", { name: /^Light/ }).isChecked()).toBe(true)
  await visitor.finish(/ERR_INTERNET_DISCONNECTED/)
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
  await visitor.see(laptop.userCode)
  await visitor.button("Allow").click()
  await visitor.heading("Go back to your terminal")
  expect(await poll(laptop)).toMatchObject({ status: "approved", email: OWNER })

  const other = await start("Other")
  await page.goto("/device")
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
  await page.getByRole("link", { name: "Settings" }).click()
  await visitor.button("Remove Laptop").click()
  await visitor.button("Remove for good Laptop").click()
  await visitor.see("None yet")
  await visitor.finish(/status of 404.* \/api\/device\/request$/)
}, 20_000)

test("should turn away an address until an owner invites it", async () => {
  const server = startServer()
  const owner = await Visitor.open(server)
  await owner.setUp()

  const friend = await Visitor.open(server)
  server.google.account = "friend@example.com"
  await friend.signIn()
  await friend.heading("You’re not invited yet")
  await friend.see("friend@example.com isn’t invited to Sooth. Ask an owner to invite this address.")

  await owner.page.getByRole("link", { name: "Settings" }).click()
  await owner.page.getByLabel(/email/).fill("friend@example.com")
  await owner.button("Invite").click()
  await owner.button("Copy link").click()
  await owner.see("Copied")
  const link = await owner.page.evaluate(() => navigator.clipboard.readText())
  await friend.page.goto(link)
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

  await visitor.button("Sign out").click()
  await visitor.heading(/Sooth turns the way you talk/)
  expect(await visitor.storedKeys()).toEqual([])
  expect((await visitor.context.cookies()).map(({ name }) => name)).not.toContain("sooth_session")
  await visitor.signIn()
  await visitor.unlock(key)
  await visitor.see("ZEBRA5")
  await visitor.finish(/status of 401/)
}, 20_000)

test("should cache hashed files for good, never the page, and answer unknown paths with a 404 page", async () => {
  const server = startServer()
  const home = await server.request("GET", "/", null)
  expect(home.headers.get("cache-control")).toBe("no-store")
  const script = (await home.text()).match(/src="(\/[^"]+\.js)"/)![1]!
  expect((await server.request("GET", script, null)).headers.get("cache-control")).toContain("immutable")

  const visitor = await Visitor.open(server)
  expect((await visitor.page.goto("/nowhere"))!.status()).toBe(404)
  await visitor.heading("There’s nothing here")
  await visitor.finish(/status of 404.* \/nowhere$/)
})
