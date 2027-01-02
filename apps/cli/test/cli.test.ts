import { afterEach, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Api } from "@sooth/client"
import { accountKeys } from "@sooth/client/link-device"
import { LiveSettings } from "@sooth/client/live-settings"
import { createRecoveryKey, identityFromRecoveryKey, sealForLink, toBase64 } from "@sooth/crypto"
import { DEFAULT_SETTINGS, readLinkKey } from "@sooth/protocol"
import { Proxy } from "../../../packages/client/test/proxy"
import { talk, TestGateway } from "../../gateway/test/test-gateway"
import { completion, joinAudio, OWNER, PAUSE, range, said, speak, TestServer } from "../../server/test/harness"

const CLI = join(import.meta.dir, "../src/index.ts")

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const readText = (stream: ReadableStream) => new Response(stream).text()

interface Result {
  code: number
  stdout: string
  stderr: string
}

class Machine {
  readonly credentials: string
  readonly env: Record<string, string | undefined>
  /** Everything any command printed. */
  output = ""

  constructor(
    readonly server: TestServer,
    readonly cookie: string,
    readonly recoveryKey: string,
    readonly dir = mkdtempSync(join(tmpdir(), "sooth-cli-")),
  ) {
    const config = join(dir, "config")
    this.credentials = join(config, "sooth/credentials.json")
    this.env = { PATH: process.env.PATH, HOME: dir, XDG_CONFIG_HOME: config, NO_COLOR: "1" }
    cleanups.push(() => rmSync(this.dir, { recursive: true, force: true }))
  }

  spawn(args: string[], stdin?: string) {
    const child = Bun.spawn([process.execPath, CLI, ...args], {
      cwd: this.dir,
      env: this.env,
      stdin: stdin === undefined ? "ignore" : Buffer.from(stdin),
      stdout: "pipe",
      stderr: "pipe",
    })
    cleanups.push(() => child.kill("SIGKILL"))
    return child
  }

  async run(...args: string[]): Promise<Result> {
    return this.finish(this.spawn(args))
  }

  async finish(child: ReturnType<Machine["spawn"]>): Promise<Result> {
    const [stdout, stderr] = await Promise.all([readText(child.stdout), readText(child.stderr)])
    this.output += stdout + stderr
    return { code: await child.exited, stdout, stderr }
  }

  async json<T>(...args: string[]): Promise<T> {
    const { stdout, stderr, code } = await this.run(...args, "--json")
    if (code !== 0) throw new Error(`exit ${code}: ${stderr}`)
    return JSON.parse(stdout) as T
  }

  approve(userCode: string, sealedKey: string | null = null): Promise<Response> {
    return this.server.request("POST", "/api/device/approve", this.cookie, { userCode, allow: true, sealedKey })
  }

  /** Approves the request as soon as the CLI shows its code, from a browser that has `browserKey`. */
  async login(
    args: string[],
    { stdin, url = this.server.baseUrl, browserKey }: { stdin?: string; url?: string; browserKey?: string } = {},
  ) {
    const child = this.spawn(["login", "--server", url, ...args], stdin)
    let stderr = ""
    let approved = false
    const reading = (async () => {
      const decoder = new TextDecoder()
      for await (const chunk of child.stderr as unknown as AsyncIterable<Uint8Array>) {
        stderr += decoder.decode(chunk, { stream: true })
        const code = stderr.match(/shows (\w{4}-\w{4})/)?.[1]
        if (code && !approved) {
          approved = true
          const linkKey = readLinkKey(new URL(stderr.match(/Open (\S+)/)![1]!).hash)
          await this.approve(code, linkKey && browserKey ? await sealForLink(linkKey, browserKey) : null)
        }
      }
    })()
    const stdout = await readText(child.stdout)
    await reading
    this.output += stdout + stderr
    return { code: await child.exited, stdout, stderr }
  }

  writeKey(key = this.recoveryKey): string {
    const path = join(this.dir, "key.txt")
    writeFileSync(path, `${key}\n`)
    return path
  }

  writeWav(...parts: Uint8Array[]): string {
    const pcm = joinAudio(...parts)
    const header = Buffer.alloc(44)
    header.write("RIFF")
    header.writeUInt32LE(36 + pcm.length, 4)
    header.write("WAVEfmt ", 8)
    header.writeUInt32LE(16, 16)
    header.writeUInt16LE(1, 20)
    header.writeUInt16LE(1, 22)
    header.writeUInt32LE(16_000, 24)
    header.writeUInt32LE(32_000, 28)
    header.writeUInt16LE(2, 32)
    header.writeUInt16LE(16, 34)
    header.write("data", 36)
    header.writeUInt32LE(pcm.length, 40)
    const path = join(this.dir, "memo.wav")
    writeFileSync(path, Buffer.concat([header, pcm]))
    return path
  }

  expectNoSecrets(): void {
    expect(this.output).not.toContain(this.recoveryKey)
    expect(this.output).not.toContain(this.recoveryKey.replaceAll("-", ""))
    expect(this.output).not.toMatch(/sooth_[\w-]{20,}/)
  }
}

async function createMachine(server = new TestServer(), email = OWNER): Promise<Machine> {
  const cookie = (await server.googleLogin(email)).headers.getSetCookie()[0]!.split(";")[0]!
  const recoveryKey = await createRecoveryKey()
  const identity = await identityFromRecoveryKey(recoveryKey)
  await server.request("PUT", "/api/me/public-key", cookie, { publicKey: toBase64(identity.publicKey) })
  await server.useFakeProvider(cookie, identity)
  return new Machine(server, cookie, recoveryKey)
}

async function signedIn(server?: TestServer): Promise<Machine> {
  const machine = await createMachine(server)
  expect((await machine.login(["--key-file", machine.writeKey()])).code).toBe(0)
  return machine
}

async function until(check: () => unknown): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${check}`)
    await Bun.sleep(5)
  }
}

test("should sign in, keep credentials private and sign out when run headless", async () => {
  const machine = await createMachine()
  const login = await machine.login([], { stdin: machine.recoveryKey.toLowerCase() })
  expect(login).toMatchObject({ code: 0, stdout: "Ready. Try `sooth list`.\n" })
  expect(login.stderr).toContain(`${machine.server.baseUrl}/app/device?code=`)
  expect(statSync(machine.credentials).mode & 0o777).toBe(0o600)
  expect(statSync(join(machine.credentials, "..")).mode & 0o777).toBe(0o700)

  const me = await machine.json("whoami")
  expect(me).toEqual({ email: OWNER, server: machine.server.baseUrl, owner: true, hasKey: true })
  expect((await machine.run("login")).stderr).toContain("Already signed in")

  expect(await machine.run("logout")).toMatchObject({ code: 0, stdout: "Signed out.\n" })
  expect(existsSync(machine.credentials)).toBe(false)
  expect(await (await machine.server.request("GET", "/api/devices", machine.cookie)).json()).toEqual([])
  expect(await machine.run("whoami")).toMatchObject({ code: 1, stderr: "You're not signed in. Run `sooth login`.\n" })
  machine.expectNoSecrets()
  expect(machine.output.toUpperCase()).not.toContain(machine.recoveryKey)
}, 20_000)

test("should get the key from the browser that allows it, but only the account's own", async () => {
  const machine = await createMachine()
  const { code, stderr } = await machine.login([], { browserKey: await createRecoveryKey() })
  expect(code).toBe(1)
  expect(stderr).toContain("belongs to another account")
  expect(await machine.json("whoami")).toMatchObject({ hasKey: false })
  await machine.run("logout")

  const login = await machine.login([], { browserKey: machine.recoveryKey })
  expect(login).toMatchObject({ code: 0, stdout: "Ready. Try `sooth list`.\n" })
  expect(login.stderr).toContain("Your browser gave this device your recovery key.")
  expect(await machine.json("words")).toEqual({ words: [] })
  machine.expectNoSecrets()

  await machine.run("logout")
  // Whoever doesn't want the key here doesn't ask for it either.
  const without = await machine.login(["--no-key"], { browserKey: machine.recoveryKey })
  expect(without.stderr).not.toContain("#key=")
}, 20_000)

test.each([
  ["on one line", (key: string) => `x\x7f${key}\r`],
  ["as separate lines", (key: string) => `${key.replaceAll("-", "\r")}\r`],
  ["as lines in several pastes", (key: string) => `${key.slice(0, 35)}\r\n\n|${key.slice(35)}\r`],
])("should ask for the key without echoing it when it is given %s", async (_, typed) => {
  const machine = await createMachine()
  let screen = ""
  const child = Bun.spawn([process.execPath, CLI, "login", "--server", machine.server.baseUrl], {
    env: machine.env,
    terminal: { cols: 100, rows: 30, data: (_terminal, data) => void (screen += new TextDecoder().decode(data)) },
  })
  cleanups.push(() => child.kill("SIGKILL"))
  await until(() => /shows \w{4}-\w{4}/.test(screen))
  await machine.approve(screen.match(/shows (\w{4}-\w{4})/)![1]!)
  await until(() => screen.includes("hidden"))
  const [first, second] = typed(machine.recoveryKey).split("|")
  child.terminal!.write(first!)
  if (second) {
    await until(() => screen.includes("28 of 56 characters so far"))
    child.terminal!.write(second)
  }
  expect(await child.exited).toBe(0)
  child.terminal!.close()
  expect(screen).toContain("Ready.")
  machine.output += screen
  machine.expectNoSecrets()
  expect((await machine.json<{ hasKey: boolean }>("whoami")).hasKey).toBe(true)
}, 20_000)

test("should not save a recovery key when it is wrong", async () => {
  const machine = await createMachine()
  const other = await createRecoveryKey()
  const login = await machine.login(["--key-file", machine.writeKey(other)])
  expect(login.code).toBe(1)
  expect(login.stderr).toContain("belongs to another account")
  expect(readFileSync(machine.credentials, "utf8")).toContain('"recoveryKey": null')

  const mistyped = await machine.run("key", "--key-file", machine.writeKey(other.slice(1)))
  expect(mistyped).toMatchObject({ code: 1 })
  expect(mistyped.stderr).toContain("isn't a valid recovery key")
  const asPath = await machine.run("key", "--key-file", machine.recoveryKey)
  expect(asPath.stderr).toContain("path of a file")
  expect(await machine.run("key", machine.recoveryKey)).toMatchObject({ code: 2 })
  expect((await machine.run("list")).stderr).toContain("`sooth key`")

  expect(await machine.run("key", "--key-file", machine.writeKey())).toMatchObject({ code: 0 })
  expect(await machine.run("list")).toMatchObject({ code: 0, stderr: "No recordings yet.\n" })
  expect(machine.output).not.toContain(other.slice(1))
  machine.expectNoSecrets()
}, 20_000)

test("should change words and settings, also on two devices at once", async () => {
  const machine = await signedIn()
  expect(await machine.json("words", "add", "Threa", " Sooth ")).toEqual({ words: ["Threa", "Sooth"] })
  expect((await machine.run("words", "remove", "threa")).stdout).toBe("Sooth\n")
  expect((await machine.run("words", "remove", "nope")).code).toBe(1)
  expect(await machine.json("settings", "level", "light")).toEqual({
    model: "deepgram/nova-3",
    "only-my-voice": "off",
    cleanup: "openai/gpt-6-luna",
    level: "light",
    instructions: "",
  })
  const instructions = "Never end with a period."
  expect(await machine.json("settings", "instructions", instructions)).toMatchObject({ level: "light", instructions })
  expect(await machine.run("settings", "instructions", "x".repeat(2_001))).toMatchObject({ code: 2, stdout: "" })
  expect(await machine.run("settings", "level", "loud")).toMatchObject({ code: 2, stdout: "" })
  expect((await machine.run("settings", "only-my-voice", "on")).stderr).toContain("does nothing with this model")
  const soniox = await machine.run("settings", "model", "soniox/stt-rt-v6")
  expect(soniox.stdout).toContain("only-my-voice on\n")
  expect(soniox.stderr).not.toContain("does nothing")
  await machine.run("settings", "model", "deepgram/nova-3")

  await Promise.all(["Anna", "Bo", "Cy"].map((word) => machine.run("words", "add", word)))
  expect((await machine.json<{ words: string[] }>("words")).words.toSorted()).toEqual(["Anna", "Bo", "Cy", "Sooth"])
  expect(await machine.run("words", "add", "x".repeat(51))).toMatchObject({ code: 2 })
  const tooMany = await machine.run("words", "add", ...Array.from({ length: 97 }, (_, i) => `word ${i}`))
  expect(tooMany).toMatchObject({ code: 1, stderr: "There is room for 100 words. Remove some first.\n" })

  await machine.run("transcribe", machine.writeWav(speak(1)))
  const [request] = machine.server.openRouter.requests
  expect(request!.system).toContain(instructions)
  expect(machine.server.provider.urls[0]!.searchParams.getAll("keyterm").toSorted()).toEqual(["Anna", "Bo", "Cy", "Sooth"])
}, 20_000)

test("should write a snippet's text when its phrase is said, without the server getting to know the text", async () => {
  const machine = await signedIn()
  const [phrase, text] = [said(2), "ada@example.com"]
  expect((await machine.run("snippets", "add", phrase)).code).toBe(2)
  await machine.json("snippets", "add", phrase, "old")
  expect(await machine.json("snippets", "add", ` ${phrase.toUpperCase()} `, text)).toEqual({
    snippets: [{ phrase: phrase.toUpperCase(), text }],
  })
  machine.server.openRouter.answer = () => completion(`Write to ⟦${phrase}⟧.`)
  const spoken = await machine.json<{ id: string; text: string }>("transcribe", machine.writeWav(speak(1, 2)))
  expect(spoken.text).toBe(`Write to ${text}.`)
  expect(await machine.json("show", spoken.id)).toMatchObject({ text: spoken.text, raw: said(1, 2) })
  expect((await machine.run("search", text)).stdout).toContain(text)
  const requests = JSON.stringify(machine.server.openRouter.requests)
  expect(requests.toLowerCase()).toContain(phrase)
  expect(requests).not.toContain(text)

  expect(await machine.run("snippets", "remove", "nope")).toMatchObject({ code: 1 })
  expect(await machine.json("snippets", "remove", phrase)).toEqual({ snippets: [] })
  expect((await machine.run("show", spoken.id)).stdout).toBe(`Write to ${phrase.toUpperCase()}.\n`)
}, 20_000)

test("should only transcribe, and say what is missing, when signed in without a key", async () => {
  const machine = await createMachine()
  expect(await machine.login(["--no-key"])).toMatchObject({ code: 0 })
  const file = machine.writeWav(speak(1, 2))
  const { code, stdout, stderr } = await machine.run("transcribe", file, "--model", "deepgram/nova-3")
  expect({ code, stdout }).toEqual({ code: 0, stdout: `${said(1, 2).toUpperCase()}\n` })
  expect(stderr).toContain("Without your recovery key this uses Sooth's models, without your words, snippets and settings.")
  for (const command of [["list"], ["words"], ["words", "add", "Anna"], ["settings"]]) {
    const refused = { code: 1, stdout: "", stderr: "This needs your recovery key. Add it with `sooth key`.\n" }
    expect(await machine.run(...command)).toEqual(refused)
  }
}, 20_000)

test("should list, search, show, save and delete recordings", async () => {
  const machine = await signedIn()
  await machine.run("transcribe", machine.writeWav(speak(1, 2)))
  const second = await machine.json<{ id: string }>("transcribe", machine.writeWav(speak(3, 4, 5)))
  const short = second.id.slice(5, 13)

  const list = await machine.run("list")
  expect(list.stdout.split("\n")).toHaveLength(3)
  expect(list.stdout).toStartWith(short)
  expect(await machine.json<{ recordings: object[] }>("list", "--limit", "1")).toMatchObject({
    recordings: [{ id: second.id, text: said(3, 4, 5).toUpperCase() }],
  })
  const found = await machine.json<{ recordings: { raw: string }[] }>("search", "Zebra1 zebra2")
  expect(found.recordings.map(({ raw }) => raw)).toEqual([said(1, 2)])
  expect((await machine.run("show", short)).stdout).toBe(`${said(3, 4, 5).toUpperCase()}\n`)
  expect((await machine.run("show", second.id, "--raw")).stdout).toBe(`${said(3, 4, 5)}\n`)
  expect((await machine.run("show", "take_")).stderr).toContain("More than one")

  expect(await machine.run("audio", short, "-o", "memo.ogg")).toMatchObject({ code: 0, stdout: "memo.ogg\n" })
  expect(readFileSync(join(machine.dir, "memo.ogg")).subarray(0, 4).toString()).toBe("OggS")
  expect((await machine.run("delete", short)).code).toBe(0)
  expect(await machine.run("show", short)).toMatchObject({ code: 1, stdout: "" })
  expect(machine.server.blobs()).toHaveLength(1)
  machine.expectNoSecrets()
}, 30_000)

test("should go on past a recording that can't be opened when listing and searching", async () => {
  const machine = await signedIn()
  const ids: string[] = []
  for (const word of [1, 2, 3]) {
    ids.push((await machine.json<{ id: string }>("transcribe", machine.writeWav(speak(word)))).id)
  }
  const { transcriptionModel, cleanupModel, cleanupLevel } = DEFAULT_SETTINGS
  const broken = { payload: "A".repeat(80), transcriptionModel, cleanupModel, cleanupLevel }
  await machine.server.request("PUT", `/api/recordings/${ids[1]}/payload`, machine.cookie, broken)

  const list = await machine.run("list")
  expect(list).toMatchObject({ code: 0, stderr: "" })
  const rows = list.stdout.trim().split("\n")
  expect(rows).toHaveLength(3)
  expect(rows[1]).toContain("Can't be opened")
  const listed = await machine.json<{ recordings: object[] }>("list")
  expect(listed.recordings).toMatchObject([
    { id: ids[2], raw: said(3) },
    { id: ids[1], error: { code: "cant_open" } },
    { id: ids[0], raw: said(1) },
  ])
  expect(listed.recordings[1]).not.toHaveProperty("payload")

  const search = await machine.run("search", said(1))
  expect(search.code).toBe(0)
  expect(search.stdout).toMatch(/Can't be opened.*\n.*ZEBRA1\n$/)
  expect((await machine.run("search", "nowhere")).stderr).toBe("Nothing found.\n")
}, 20_000)

test("should lose no words when the connection drops during transcribe", async () => {
  const server = new TestServer({ providers: { deepgram: { maxSpeed: 5 } } })
  const machine = await createMachine(server)
  const proxy = new Proxy(server.baseUrl)
  cleanups.push(() => proxy.stop())
  await machine.login(["--key-file", machine.writeKey()], { url: proxy.url })

  const child = machine.spawn(["transcribe", machine.writeWav(speak(...range(1, 12)), PAUSE, speak(...range(13, 30)))])
  await until(() => server.provider.live.size)
  await Bun.sleep(300)
  proxy.cut()
  const { code, stdout, stderr } = await machine.finish(child)
  expect(stderr).toContain("Trying again")
  expect(stdout).toBe(`${said(...range(1, 30)).toUpperCase()}\n`)
  expect(code).toBe(0)
  expect((await machine.json<{ recordings: object[] }>("list")).recordings).toHaveLength(1)
}, 20_000)

test("should store nothing when transcribe is interrupted or told not to save", async () => {
  const server = new TestServer({ providers: { deepgram: { maxSpeed: 1 } } })
  const machine = await signedIn(server)
  const child = machine.spawn(["transcribe", machine.writeWav(speak(...range(1, 30)))])
  await until(() => server.provider.live.size)
  child.kill("SIGINT")
  const stopped = await machine.finish(child)
  expect(stopped).toMatchObject({ code: 1, stdout: "" })
  expect(stopped.stderr).toContain("Nothing was saved")
  await until(() => !server.provider.live.size)

  expect(await machine.json("transcribe", machine.writeWav(speak(1)), "--no-save")).toMatchObject({ id: null })
  expect((await machine.json<{ recordings: object[] }>("list")).recordings).toEqual([])
}, 20_000)

test("should show what other models make of a recording when comparing", async () => {
  const machine = await signedIn()
  await machine.json("words", "add", "Threa")
  // Loud enough for Opus to keep something of it.
  machine.server.openRouter.answer = () => completion(said(1, 2, 3).toUpperCase())
  const { id } = await machine.json<{ id: string }>("transcribe", machine.writeWav(speak(4_000, 9_000, 20_000)))
  await machine.json("words", "remove", "Threa")
  machine.server.openRouter.answer = ({ model }) =>
    completion(model.includes("haiku") ? "ZEBRA1 OKAPI ZEBRA3" : said(1, 2, 3).toUpperCase())

  const models = "openai/gpt-6-luna,anthropic/claude-haiku-5.5"
  const compared = await machine.run("compare", id, "--cleanup-models", models)
  expect(compared.stdout).toContain("Same words as the original.")
  expect(compared.stdout).toContain("Diff: ZEBRA1 [-ZEBRA2-] {+OKAPI+} ZEBRA3")
  expect(compared.code).toBe(0)
  expect(machine.server.provider.urls.at(-1)!.searchParams.getAll("keyterm")).toEqual(["Threa"])

  const failed = await machine.run("compare", id, "--models", "deepgram/nova-3,soniox/stt-rt-v6", "--json")
  expect(failed.code).toBe(1)
  expect(JSON.parse(failed.stdout).results).toMatchObject([
    { transcriptionModel: "deepgram/nova-3", diff: [{ type: "same" }] },
    { transcriptionModel: "soniox/stt-rt-v6", error: { code: "transcription_unavailable" } },
  ])
  expect((await machine.json<{ recordings: object[] }>("list")).recordings).toHaveLength(1)
}, 30_000)

test("should have someone's own models transcribe, and never Sooth's while they do", async () => {
  const machine = await signedIn()
  const { server, recoveryKey } = machine
  const gateway = new TestGateway()
  cleanups.push(() => void gateway.close())
  const { token, userId } = JSON.parse(readFileSync(machine.credentials, "utf8"))
  const { pieces } = accountKeys(userId, await identityFromRecoveryKey(recoveryKey))
  const { settings } = await LiveSettings.load(new Api(server.baseUrl, token), pieces)
  await settings.connectGateway(gateway.link())

  const wav = machine.writeWav(talk(1, 2))
  const { id, text } = await machine.json<{ id: string; text: string }>("transcribe", wav)
  expect(text).toBe(said(1, 2).toUpperCase())
  expect(await machine.json("show", id)).toMatchObject({ text, transcriptionModel: "own" })
  for (const command of [["transcribe", wav, "--model", "deepgram/nova-3"], ["compare", id]]) {
    const { code, stderr } = await machine.run(...command)
    expect({ code, stderr }).toEqual({
      code: 1,
      stderr:
        "Your own models on Desk do the work, so you can't choose Sooth's. Turn yours off in the settings first.\n",
    })
  }
  gateway.home.removeLink("me")
  const failed = await machine.run("transcribe", wav)
  expect(failed.stderr).toContain("Desk doesn’t know this link any more.")
  expect(server.provider.urls).toEqual([])
  expect(server.openRouter.requests).toEqual([])
}, 20_000)

test("should list devices and refuse a device after it is revoked", async () => {
  const machine = await signedIn()
  const other = await signedInAgain(machine)
  const { devices } = await machine.json<{ devices: { id: string; current: boolean }[] }>("devices")
  expect(devices).toHaveLength(2)
  const otherId = devices.find(({ current }) => !current)!.id
  const ownId = devices.find(({ current }) => current)!.id
  expect((await machine.run("devices", "revoke", ownId)).stderr).toContain("`sooth logout`")
  expect((await machine.run("devices", "revoke", otherId.slice(4, 16))).code).toBe(0)
  const { code, stderr } = await other.run("whoami")
  expect({ code, stderr }).toEqual({ code: 1, stderr: "This device is signed out. Run `sooth login`.\n" })
  expect((await other.login(["--no-key"])).code).toBe(0)
}, 20_000)

async function signedInAgain({ server, cookie, recoveryKey }: Machine): Promise<Machine> {
  const machine = new Machine(server, cookie, recoveryKey)
  await machine.login(["--no-key"])
  return machine
}

test("should keep the recovery key when signing in again after the device was revoked", async () => {
  const machine = await signedIn()
  const revoke = async () => {
    const devices = await machine.server.request("GET", "/api/devices", machine.cookie)
    const [device] = (await devices.json()) as { id: string }[]
    await machine.server.request("DELETE", `/api/devices/${device!.id}`, machine.cookie)
  }
  await revoke()
  const again = await machine.login([])
  expect(again).toMatchObject({ code: 0, stdout: "Ready. Try `sooth list`.\n" })
  expect(again.stderr).not.toContain("hidden")
  expect(await machine.run("list")).toMatchObject({ code: 0 })

  // Another account must not take the key's place either.
  await revoke()
  await machine.server.request("POST", "/api/invites", machine.cookie, { email: "friend@example.com" })
  const friend = await createMachine(machine.server, "friend@example.com")
  const before = readFileSync(machine.credentials, "utf8")
  const other = await new Machine(machine.server, friend.cookie, friend.recoveryKey, machine.dir).login(["--no-key"])
  expect(other).toMatchObject({ code: 1, stdout: "" })
  expect(other.stderr).toContain("`sooth logout`")
  expect(readFileSync(machine.credentials, "utf8")).toBe(before)
  expect(await (await machine.server.request("GET", "/api/devices", friend.cookie)).json()).toEqual([])
}, 20_000)

test("should name logout when signing in to another server, and sign out although the old one is gone", async () => {
  const old = await signedIn()
  await old.server.stop()
  const server = new TestServer()
  await server.createUser()
  const refused = await old.run("login", "--server", server.baseUrl)
  expect(refused.code).toBe(1)
  expect(refused.stderr).toContain(old.server.baseUrl)
  expect(refused.stderr).toContain("`sooth logout`")
  const logout = await old.run("logout")
  expect(logout.code).toBe(1)
  expect(logout.stderr).toContain("Remove this device there too")
  expect(existsSync(old.credentials)).toBe(false)
}, 20_000)

test("should print one JSON document and exit 1 or 2 when something is wrong", async () => {
  const machine = await signedIn()
  const wrong = async (code: number, error: string, ...args: string[]) => {
    const result = await machine.run(...args, "--json")
    expect(result.code).toBe(code)
    expect(JSON.parse(result.stdout).error.code).toBe(error)
    expect(result.stderr).not.toBe("")
  }
  await wrong(2, "usage", "dance")
  await wrong(2, "usage", "list", "--limit", "many")
  await wrong(2, "usage", "show", "--nope")
  await wrong(1, "not_found", "show", "abcd")
  await wrong(1, "not_found", "transcribe", "nowhere.wav")
  await wrong(1, "bad_audio", "transcribe", machine.writeKey())
  await machine.server.stop()
  await wrong(1, "unreachable", "whoami")
  // Nothing is left signed in here, even though the server couldn't be told.
  expect((await machine.run("logout")).code).toBe(1)
  expect(existsSync(machine.credentials)).toBe(false)
  machine.expectNoSecrets()
}, 20_000)

test("should show help with an example for every command", async () => {
  const machine = await createMachine()
  const { stdout, code } = await machine.run("--help")
  expect(code).toBe(0)
  const names = [...stdout.matchAll(/^  (\w+)/gm)].map((match) => match[1]!)
  expect(names).toHaveLength(16)
  for (const help of await Promise.all(names.map((name) => machine.run(name, "--help")))) {
    expect(help.code).toBe(0)
    expect(help.stdout).toMatch(/^Example: sooth /m)
  }
}, 20_000)
