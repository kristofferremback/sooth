import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ServerWebSocket } from "bun"
import { createRecoveryKey, identityFromRecoveryKey, toBase64, type Identity } from "@sooth/crypto"
import {
  BYTES_PER_MS,
  encodeFrame,
  FRAME_MS,
  type ClientMessage,
  type DeviceAnswer,
  type DevicePoll,
  type DeviceStart,
  type LiveMessage,
  type Me,
  type ServerMessage,
  type SettingsPatch,
  type StartMessageInput,
} from "@sooth/protocol"
import { parseConfig } from "../src/config"
import type { LogFields } from "../src/log"
import { connect, type Sql } from "../src/db"
import { newId } from "../src/ids"
import { createServer, type ServerDeps, type SoothServer } from "../src/server"
import type { Timing } from "../src/timing"

export const SECRETS = {
  SESSION_SECRET: "session-secret-session-secret-session-secret",
  WORKOS_API_KEY: "workos-secret",
  OPENROUTER_API_KEY: "openrouter-secret",
  DEEPGRAM_API_KEY: "deepgram-secret",
}
export const OWNER = "owner@example.com"
export const FAKE_PROVIDER: SettingsPatch = { transcriptionModel: "deepgram/nova-3" }
const TAKE_SETTINGS = { ...FAKE_PROVIDER, words: ["Threa"] }
const CHUNK_BYTES = FRAME_MS * BYTES_PER_MS

/** Each word is 100 ms of audio whose samples are its number, so what the fake hears depends only on the audio. */
export function speak(...words: number[]): Uint8Array {
  const samples = new Int16Array((words.length * CHUNK_BYTES) / 2)
  words.forEach((word, i) => samples.fill(word, (i * CHUNK_BYTES) / 2, ((i + 1) * CHUNK_BYTES) / 2))
  return new Uint8Array(samples.buffer)
}
/** Long enough for the fake to end the utterance. */
export const PAUSE = speak(0, 0, 0, 0, 0, 0, 0)
export const said = (...words: number[]) => words.map((word) => `zebra${word}`).join(" ")
export const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
export const joinAudio = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts))

const SILENT_CHUNKS_BEFORE_FINAL = 6

interface FakeConnection {
  words: number[]
  silence: number
  /** In chunks since the start of the session. */
  heard: number
  settled: number
}

function isLoud(audio: Buffer): boolean {
  for (let at = 0; at < audio.length - 1; at += 2) if (Math.abs(audio.readInt16LE(at)) > 1_000) return true
  return false
}

/** Speaks Deepgram's protocol. */
export class FakeProvider {
  readonly urls: URL[] = []
  readonly live = new Set<ServerWebSocket<FakeConnection>>()
  refuse = false
  /** How many sessions, from now on, never answer when they are told that was all. */
  stalls = 0
  /** How far behind the audio its answers are. */
  lagMs = 0
  timestamps = true
  /** Opus changes the samples. For audio that has been through it, any sound is this word. */
  hears: number | null = null
  /** What it writes for the words that it heard. */
  writes = said
  chunks = 0
  private readonly server = Bun.serve<FakeConnection>({
    port: 0,
    fetch: (req, server) => {
      this.urls.push(new URL(req.url))
      if (this.refuse) return new Response("no", { status: 503 })
      server.upgrade(req, { data: { words: [], silence: 0, heard: 0, settled: 0 } })
    },
    websocket: {
      open: (ws) => void this.live.add(ws),
      close: (ws) => void this.live.delete(ws),
      message: async (ws, data) => {
        if (this.lagMs) await Bun.sleep(this.lagMs)
        if (typeof data === "string") {
          if (this.stalls-- > 0) return
          this.finalize(ws)
          ws.send(JSON.stringify({ type: "Metadata" }))
          ws.close(1000)
          return
        }
        this.chunks++
        ws.data.heard++
        const word = this.hears === null ? data.readInt16LE(0) : isLoud(data) ? this.hears : 0
        if (word) {
          ws.data.silence = 0
          ws.data.words.push(word)
          this.answer(ws, false)
        } else if (++ws.data.silence === SILENT_CHUNKS_BEFORE_FINAL) {
          this.finalize(ws)
        }
      },
    },
  })
  readonly url = `ws://localhost:${this.server.port}/v1/listen`

  private finalize(ws: ServerWebSocket<FakeConnection>): void {
    if (ws.data.words.length) this.answer(ws, true)
    ws.data.words = []
    ws.data.settled = ws.data.heard
  }

  private answer(ws: ServerWebSocket<FakeConnection>, final: boolean): void {
    const { words, settled, heard } = ws.data
    const times = { start: (settled * FRAME_MS) / 1000, duration: ((heard - settled) * FRAME_MS) / 1000 }
    const channel = { alternatives: [{ transcript: this.writes(...words) }] }
    ws.send(JSON.stringify({ type: "Results", is_final: final, ...(this.timestamps && times), channel }))
  }

  crash(): void {
    for (const ws of this.live) ws.close(1011, "zebra1 went wrong")
  }

  stop(): void {
    void this.server.stop(true)
  }
}

export interface CleanupRequest {
  model: string
  temperature: number
  reasoning: unknown
  provider: unknown
  system: string
  user: string
  transcript: string
}

/** Answers with the transcript in capitals unless `answer` says otherwise, and with `change` about selected text. */
export class FakeOpenRouter {
  readonly requests: CleanupRequest[] = []
  answer: (request: CleanupRequest) => Response | Promise<Response> = ({ transcript }) =>
    completion(transcript.toUpperCase())
  change = "<new_text/>"
  /** What there is to learn from a correction. */
  lesson: (user: string) => string = () => "<nothing/>"
  private readonly server = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const { messages, ...rest } = (await req.json()) as { messages: { content: string }[] } & CleanupRequest
      const user = messages[1]!.content
      const transcript = user.match(/<transcript>\n([\s\S]*)\n<\/transcript>/)?.[1] ?? ""
      const request = { ...rest, system: messages[0]!.content, user, transcript }
      this.requests.push(request)
      if (user.includes("<heard>")) return completion(this.lesson(user))
      return user.includes("<selected_text>") ? completion(this.change) : this.answer(request)
    },
  })
  readonly url = `http://localhost:${this.server.port}/chat/completions`
  stop(): void {
    void this.server.stop(true)
  }
}

export function completion(content: string, finishReason = "stop"): Response {
  const usage = { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 }
  return Response.json({ choices: [{ finish_reason: finishReason, message: { content } }], usage })
}

/**
 * Remembers what it would have emailed. With Google it says yes to whatever email the "code" is, and sends a browser
 * straight back as `account`.
 */
class FakeWorkOs {
  account = OWNER
  readonly emails: { to: string; code: string }[] = []
  /** Whom it has an account for, and whether they showed that the address is theirs. */
  readonly users = new Map<string, boolean>()
  status = 200
  /** How someone who comes back with a code signed in there. */
  method = "GoogleOAuth"
  private readonly server = Bun.serve({
    port: 0,
    fetch: async (req) => {
      if (this.status !== 200) return new Response("no", { status: this.status })
      const { pathname, searchParams } = new URL(req.url)
      const path = pathname.replace("/user_management/", "")
      if (path === "authorize") {
        const back = new URLSearchParams({ code: this.account, state: searchParams.get("state")! })
        return Response.redirect(`${searchParams.get("redirect_uri")}?${back}`)
      }
      if (req.headers.get("authorization") !== `Bearer ${SECRETS.WORKOS_API_KEY}`) return new Response("", { status: 401 })
      const user = (email: string) => ({ id: email, email, email_verified: this.users.get(email) })
      if (path === "users") {
        const email = searchParams.get("email")!
        return Response.json({ data: this.users.has(email) ? [user(email)] : [] })
      }
      if (req.method === "DELETE") {
        const known = this.users.delete(decodeURIComponent(path.split("/")[1]!))
        return new Response(null, { status: known ? 204 : 404 })
      }
      const body = (await req.json()) as Record<string, string>
      if (path === "magic_auth") return this.sendCode(body.email!)
      const google = body.grant_type === "authorization_code"
      const email = google ? body.code! : body.email!
      const known = body.client_secret === SECRETS.WORKOS_API_KEY && body.client_id === "workos-client"
      if (!known || (!google && !this.emails.some(({ to, code }) => to === email && code === body.code))) {
        return Response.json({ error: "invalid_grant" }, { status: 400 })
      }
      if (google && this.users.get(email) === false) {
        return Response.json({ code: "email_verification_required", email }, { status: 403 })
      }
      this.users.set(email, true)
      return Response.json({ user: user(email), authentication_method: google ? this.method : "MagicAuth" })
    },
  })
  readonly url = `http://localhost:${this.server.port}`
  private sendCode(email: string): Response {
    if (email.endsWith(".invalid")) return Response.json({ code: "email_domain_not_deliverable" }, { status: 400 })
    if (!this.users.has(email)) this.users.set(email, false)
    const code = String(100_000 + this.emails.length)
    this.emails.push({ to: email, code })
    return Response.json({ code, user_id: email }, { status: 201 })
  }
  async isEmpty(...but: string[]): Promise<void> {
    const deadline = Date.now() + 4_000
    while (this.users.size > but.length && Date.now() < deadline) await Bun.sleep(5)
    if ([...this.users.keys()].join() !== but.join()) throw new Error("WorkOS still has an account")
  }
  stop(): void {
    void this.server.stop(true)
  }
}

/** The page of the newest release, which sends whoever opens it to that release's own. */
class FakeReleases {
  latest: string | null = null
  /** The Mac app in it. */
  zip: string | null = null
  asked = 0
  private readonly server = Bun.serve({
    port: 0,
    fetch: ({ url }) => {
      if (url.endsWith(".zip")) return this.zip ? new Response(Bun.file(this.zip)) : new Response(null, { status: 404 })
      this.asked++
      return Response.redirect(this.latest ? `/releases/tag/v${this.latest}` : "/releases")
    },
  })
  readonly url = `http://localhost:${this.server.port}/releases/latest`
  stop(): void {
    void this.server.stop(true)
  }
}

export interface TestUser {
  id: string
  cookie: string
  token: string
  recoveryKey: string
  identity: Identity
}

const FAST: Partial<Timing> = {
  reopenDelaysMs: [5, 5, 5],
  speculateMs: 20,
  saveRetryDelaysMs: [5, 5],
  flushWaitMs: 500,
  devicePollMs: 20,
}

/** Any Postgres where databases can be made: each server in the tests has its own. */
const POSTGRES_URL = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres"

async function inPostgres(statement: string): Promise<void> {
  const sql = connect(POSTGRES_URL)
  await sql.unsafe(statement)
  await sql.end()
}

export class TestServer {
  private readonly database = `sooth_${newId("try")}`
  readonly databaseUrl = Object.assign(new URL(POSTGRES_URL), { pathname: this.database }).href
  /** Its database, past the server. */
  readonly db: Sql = connect(this.databaseUrl)
  readonly blobDir = mkdtempSync(join(tmpdir(), "sooth-"))
  readonly provider = new FakeProvider()
  readonly openRouter = new FakeOpenRouter()
  readonly logs: { event: string; fields?: LogFields }[] = []
  readonly workOs = new FakeWorkOs()
  readonly releases = new FakeReleases()
  readonly tokens: string[] = []
  private readonly port = freePort()
  /** Where everyone finds it. */
  readonly baseUrl = `http://localhost:${this.port}`
  /** Where this one is, which something in front of several would know. */
  readonly url = this.baseUrl
  private readonly others: TestServer[] = []
  /** Every request waits for it. */
  private server: Promise<SoothServer>

  constructor(
    private readonly deps: ServerDeps = {},
    private readonly env: Record<string, string> = {},
  ) {
    this.server = inPostgres(`CREATE DATABASE ${this.database}`).then(() => this.boot())
  }

  /** Stops everything and removes the data. */
  async close(): Promise<void> {
    for (const other of this.others) await other.stop()
    await this.stop()
    this.provider.stop()
    this.openRouter.stop()
    this.workOs.stop()
    this.releases.stop()
    await this.db.end()
    await inPostgres(`DROP DATABASE ${this.database} WITH (FORCE)`)
    rmSync(this.blobDir, { recursive: true, force: true })
  }

  /** Runs at the same time as this one, with the same database and blobs. */
  async another(): Promise<TestServer> {
    await this.server
    const port = freePort()
    const other: TestServer = Object.assign(Object.create(this), { port, url: `http://localhost:${port}` })
    this.others.push(other)
    await other.start()
    return other
  }

  private boot(): Promise<SoothServer> {
    const config = parseConfig({
      ...SECRETS,
      BASE_URL: this.baseUrl,
      PORT: String(this.port),
      DATABASE_URL: this.databaseUrl,
      BLOB_DIR: this.blobDir,
      WORKOS_CLIENT_ID: "workos-client",
      OWNER_EMAILS: OWNER,
      ...this.env,
    })
    return createServer(config, {
      log: (event, fields) => this.logs.push({ event, fields }),
      openRouterUrl: this.openRouter.url,
      workOsUrl: this.workOs.url,
      latestReleaseUrl: this.releases.url,
      ...this.deps,
      providers: {
        ...this.deps.providers,
        deepgram: { url: this.provider.url, maxSpeed: 1000, ...this.deps.providers?.deepgram },
      },
      timing: { ...FAST, ...this.deps.timing },
    })
  }

  /** Every request waits for this by itself. */
  get ready(): Promise<unknown> {
    return this.server
  }

  /** Same database and blobs, nothing in memory. */
  async restart(): Promise<void> {
    await this.stop()
    await this.start()
  }

  async stop(): Promise<void> {
    await (await this.server).stop()
  }

  /** After `stop`, with what is in its database by then. */
  async start(): Promise<void> {
    this.server = this.boot()
    await this.server
  }

  /** Everything in the database that gets into its backups, as it is there. */
  async stored(): Promise<string> {
    const tables = await this.db<{ name: string }[]>`
      SELECT tablename AS name FROM pg_tables
      WHERE schemaname = 'public' AND tablename NOT IN ('device_requests', 'email_codes', 'keys')`
    const rows = await Promise.all(tables.map(({ name }) => this.db`SELECT * FROM ${this.db(name)}`))
    return rows
      .flat()
      .flatMap((row) => Object.values(row as Record<string, unknown>))
      .map((value) => (value instanceof Uint8Array ? Buffer.from(value).toString("latin1") : String(value)))
      .join("\n")
  }

  blobs(): string[] {
    return (readdirSync(this.blobDir, { recursive: true }) as string[]).filter((path) => path.endsWith(".sealed"))
  }

  async request(
    method: string,
    path: string,
    credentials: string | null,
    body?: object,
    extraHeaders: Record<string, string> = {},
  ): Promise<Response> {
    await this.server
    const headers = new Headers({ origin: this.baseUrl, ...extraHeaders })
    if (credentials?.startsWith("sooth_session=")) headers.set("cookie", credentials)
    else if (credentials) headers.set("authorization", `Bearer ${credentials}`)
    return fetch(this.url + path, { method, headers, body: body && JSON.stringify(body), redirect: "manual" })
  }

  async googleLogin(email: string, next = "/", address = "192.0.2.1"): Promise<Response> {
    const login = await this.request("GET", `/login?next=${encodeURIComponent(next)}`, null)
    const state = new URL(login.headers.get("location")!).searchParams.get("state")
    return fetch(`${this.url}/auth/callback?code=${encodeURIComponent(email)}&state=${state}`, {
      headers: { cookie: login.headers.getSetCookie()[0]!.split(";")[0]!, "x-real-ip": address },
      redirect: "manual",
    })
  }

  /** The cookie of the browser that asked. */
  async askForCode(email: string): Promise<string> {
    const res = await this.request("POST", "/api/sign-in/code", null, { email })
    if (!res.ok) throw new Error(await res.text())
    return res.headers.getSetCookie()[0]!.split(";")[0]!
  }

  enterCode(cookie: string, code: string): Promise<Response> {
    return this.request("POST", "/api/sign-in", null, { code }, { cookie })
  }

  async pairDevice(cookie: string): Promise<string> {
    const start = (await (
      await this.request("POST", "/api/device/start", null, { name: "Laptop", kind: "cli" })
    ).json()) as DeviceStart
    const answer: DeviceAnswer = { userCode: start.userCode, allow: true, sealedKey: null }
    await this.request("POST", "/api/device/approve", cookie, answer)
    const poll = await this.request("POST", "/api/device/poll", null, { deviceCode: start.deviceCode })
    const { token } = (await poll.json()) as DevicePoll & { status: "approved" }
    this.tokens.push(token)
    return token
  }

  /** Signed in, with a recovery key and a device. */
  async createUser(email = OWNER): Promise<TestUser> {
    const callback = await this.googleLogin(email)
    const cookie = callback.headers.getSetCookie()[0]!.split(";")[0]!
    const recoveryKey = await createRecoveryKey()
    const identity = await identityFromRecoveryKey(recoveryKey)
    await this.request("PUT", "/api/me/public-key", cookie, { publicKey: toBase64(identity.publicKey) })
    const me = (await (await this.request("GET", "/api/me", cookie)).json()) as Me
    return { id: me.id, cookie, token: await this.pairDevice(cookie), recoveryKey, identity }
  }

  /** Makes it what the account transcribes with. Any other setting is up to the test. */
  async useFakeProvider(credentials: string, { pieces }: Identity): Promise<void> {
    const id = await pieces.idOf("choices")
    const content = await pieces.seal(id, 1, JSON.stringify({ kind: "choices", ...FAKE_PROVIDER }))
    await this.request("PUT", `/api/pieces/${id}`, credentials, { version: 1, content })
  }

  /** With the fake provider and one word, unless `start` has other settings. */
  async openTake(token: string, start?: Omit<StartMessageInput, "type">): Promise<TestTake> {
    await this.server
    const options = { headers: { authorization: `Bearer ${token}` } }
    const take = new TestTake(new WebSocket(`${this.url}/api/take`, options as never))
    await take.opened.promise
    if (start) {
      take.send({ type: "start", ...start, settings: { ...TAKE_SETTINGS, ...start.settings } } as ClientMessage)
    }
    return take
  }
}

function freePort(): number {
  const server = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = server.port!
  void server.stop(true)
  return port
}

export class TestTake {
  readonly messages: ServerMessage[] = []
  readonly opened = Promise.withResolvers<void>()
  closedWith: number | null = null
  private notify = Promise.withResolvers<void>()

  constructor(private readonly ws: WebSocket) {
    ws.addEventListener("open", () => this.opened.resolve())
    ws.addEventListener("message", ({ data }) => {
      this.messages.push(JSON.parse(data as string))
      this.changed()
    })
    ws.addEventListener("close", ({ code }) => {
      this.closedWith = code
      this.changed()
    })
  }

  private changed(): void {
    this.notify.resolve()
    this.notify = Promise.withResolvers()
  }

  async until<T>(check: () => T | undefined | false | null, what = "condition"): Promise<T> {
    const deadline = Date.now() + 4_000
    for (;;) {
      const value = check()
      if (value) return value
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(this.messages)}`)
      await Promise.race([this.notify.promise, Bun.sleep(100)])
    }
  }

  find<T extends ServerMessage["type"]>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    return this.messages.find((message): message is Extract<ServerMessage, { type: T }> => message.type === type)
  }

  waitFor<T extends ServerMessage["type"]>(type: T): Promise<Extract<ServerMessage, { type: T }>> {
    return this.until(() => this.find(type), type)
  }

  waitForClose(): Promise<number> {
    return this.until(() => this.closedWith ?? undefined, "close")
  }

  send(message: ClientMessage): void {
    this.ws.send(JSON.stringify(message))
  }

  sendAudio(audio: Uint8Array, offset = 0): void {
    for (let at = 0; at < audio.length; at += CHUNK_BYTES) {
      this.ws.send(encodeFrame(offset + at, audio.subarray(at, at + CHUNK_BYTES)))
    }
  }

  sendRaw(data: string | Uint8Array<ArrayBuffer>): void {
    this.ws.send(data)
  }

  finals(): string {
    return this.messages.flatMap((message) => (message.type === "final" ? [message.text] : [])).join(" ")
  }

  drop(): void {
    this.ws.close()
  }
}

/** Leaves out the messages that only say that the server is there. */
export async function openLive(server: TestServer, credentials: string, origin = server.baseUrl) {
  const headers = credentials.startsWith("sooth_session=")
    ? { origin, cookie: credentials }
    : { authorization: `Bearer ${credentials}` }
  const ws = new WebSocket(`${server.url}/api/live`, { headers } as never)
  const received: LiveMessage[] = []
  let arrived = Promise.withResolvers<void>()
  ws.addEventListener("message", ({ data }) => {
    received.push(JSON.parse(data as string))
    arrived.resolve()
  })
  const closed = new Promise<void>((resolve) => ws.addEventListener("close", () => resolve()))
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve())
    ws.addEventListener("error", () => reject(new Error("Refused")))
  })
  return {
    closed,
    ask: (after: number) => ws.send(JSON.stringify({ after })),
    async next(): Promise<LiveMessage & { type: "changes" }> {
      for (;;) {
        const message = received.shift()
        if (message?.type === "changes") return message
        if (message) continue
        arrived = Promise.withResolvers()
        await arrived.promise
      }
    },
  }
}

let takeNumber = 0
export const newTakeId = () => `take_${String(++takeNumber).padStart(16, "0")}`
