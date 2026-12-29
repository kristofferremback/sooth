import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { join } from "node:path"
import {
  DEFAULT_SETTINGS,
  type ApiError,
  type Device,
  type DeviceStart,
  type Invite,
  type Me,
  type NewPayload,
  type RecordingPage,
  type RecordingSummary,
  type Settings,
} from "@sooth/protocol"
import { newTakeId, OWNER, speak, TestServer, type TestUser } from "./harness"

const NEW_PAYLOAD: NewPayload = {
  payload: "c2VhbGVk",
  transcriptionModel: "soniox/stt-rt-v6",
  cleanupModel: "anthropic/claude-haiku-5.5",
  cleanupLevel: "light",
}

async function record(server: TestServer, user: TestUser): Promise<string> {
  const takeId = newTakeId()
  const take = await server.openTake(user.token, { takeId })
  take.sendAudio(speak(1))
  take.send({ type: "finish", bytes: 3200 })
  await take.waitFor("saved")
  return takeId
}

test("should admit only owners, invited addresses and existing users when Google signs them in", async () => {
  const server = new TestServer()
  const owner = await server.createUser()
  const refused = await server.googleLogin("stranger@example.com")
  expect(refused.status).toBe(403)
  expect(refused.headers.getSetCookie()).toEqual([])

  const invited = await server.request("POST", "/api/invites", owner.cookie, { email: "Friend@Example.com" })
  const invite = (await invited.json()) as Invite
  expect(invite.email).toBe("friend@example.com")
  expect(invite.url).toBe(`${server.baseUrl}/invite/${invite.token}`)
  expect((await server.googleLogin("stranger@example.com")).status).toBe(403)

  const friend = await server.createUser("friend@example.com")
  expect(await (await server.request("GET", "/api/invites", owner.cookie)).json()).toEqual([])
  expect((await server.googleLogin("friend@example.com")).status).toBe(302)
  const me = (await (await server.request("GET", "/api/me", friend.token)).json()) as Me
  expect(me).toMatchObject({ email: "friend@example.com", owner: false })
  expect((await server.request("GET", "/api/invites", friend.cookie)).status).toBe(403)
})

test("should refuse an address when its invite expired or was withdrawn", async () => {
  const server = new TestServer()
  const owner = await server.createUser()
  await server.request("POST", "/api/invites", owner.cookie, { email: "late@example.com" })
  const db = new Database(join(server.dir, "sooth.db"))
  db.run("UPDATE invites SET expires_at = 1")
  db.close()
  expect((await server.googleLogin("late@example.com")).status).toBe(403)

  const res = await server.request("POST", "/api/invites", owner.cookie, { email: "gone@example.com" })
  const { token } = (await res.json()) as Invite
  expect((await server.request("DELETE", `/api/invites/${token}`, owner.cookie)).status).toBe(204)
  expect((await server.googleLogin("gone@example.com")).status).toBe(403)
})

test("should only redirect within the site after signing in", async () => {
  const server = new TestServer()
  const location = async (next: string) => (await server.googleLogin(OWNER, next)).headers.get("location")
  expect(await location("/device?code=ABCD-1234")).toBe("/device?code=ABCD-1234")
  expect(await location("https://evil.example/x")).toBe("/")
  expect(await location("/\\evil.example")).toBe("/")
  expect(await location("/.//evil.example/x")).toBe("/")
  expect(await location("/.//host//evil.example/x")).toBe("/")
})

test("should refuse a callback with another state and a tampered session", async () => {
  const server = new TestServer()
  const { cookie } = await server.createUser()
  const callback = await fetch(`${server.baseUrl}/auth/callback?code=${OWNER}&state=x`, {
    headers: { cookie: "sooth_oauth=y:%2F" },
  })
  expect(callback.status).toBe(400)
  const tampered = cookie.replace("usr_", "usr_0")
  expect((await server.request("GET", "/api/me", tampered)).status).toBe(401)
})

test("should refuse a cookie request that changes something when it comes from another site", async () => {
  const server = new TestServer()
  const { cookie } = await server.createUser()
  const attempts: Record<string, string>[] = [{ cookie }, { cookie, origin: "https://evil.example" }]
  for (const headers of attempts) {
    const res = await fetch(`${server.baseUrl}/api/settings`, { method: "PATCH", headers, body: "{}" })
    expect(res.status).toBe(403)
  }
})

test("should return the device token exactly once when the request is approved", async () => {
  const server = new TestServer()
  const { cookie, token } = await server.createUser()
  const res = await server.request("POST", "/api/device/start", null, { name: "Pixel", kind: "android" })
  const start = (await res.json()) as DeviceStart
  expect(start.userCode).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/)
  const poll = async () =>
    (await server.request("POST", "/api/device/poll", null, { deviceCode: start.deviceCode })).json()
  expect(await poll()).toEqual({ status: "pending" })

  const typed = start.userCode.toLowerCase().replace("-", "")
  const request = await server.request("GET", `/api/device/request?code=${typed}`, cookie)
  expect(await request.json()).toEqual({ userCode: start.userCode, name: "Pixel", kind: "android" })
  const approve = (credentials: string) =>
    server.request("POST", "/api/device/approve", credentials, { userCode: typed, allow: true })
  expect((await approve(token)).status).toBe(401)
  expect((await approve(cookie)).status).toBe(204)
  expect((await approve(cookie)).status).toBe(404)

  expect(await poll()).toEqual({ status: "approved", token: expect.stringMatching(/^sooth_/), email: OWNER })
  expect(await poll()).toEqual({ status: "expired" })
})

test("should tell the device when its request is denied", async () => {
  const server = new TestServer()
  const { cookie } = await server.createUser()
  const res = await server.request("POST", "/api/device/start", null, { name: "Mac", kind: "mac" })
  const { userCode, deviceCode } = (await res.json()) as DeviceStart
  await server.request("POST", "/api/device/approve", cookie, { userCode, allow: false })
  const poll = await server.request("POST", "/api/device/poll", null, { deviceCode })
  expect(await poll.json()).toEqual({ status: "denied" })
})

test("should refuse a revoked device but let its running take finish", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const take = await server.openTake(user.token, { takeId: newTakeId() })
  take.sendAudio(speak(1))
  const [device] = (await (await server.request("GET", "/api/devices", user.token)).json()) as Device[]
  expect(device).toMatchObject({ name: "Laptop", current: true })
  expect((await server.request("DELETE", `/api/devices/${device!.id}`, user.cookie)).status).toBe(204)

  expect((await server.request("GET", "/api/me", user.token)).status).toBe(401)
  const headers = { authorization: `Bearer ${user.token}` }
  expect((await fetch(`${server.baseUrl}/api/take`, { headers })).status).toBe(401)
  take.send({ type: "finish", bytes: 3200 })
  await take.waitFor("saved")
})

test("should keep one user's recordings and devices from another", async () => {
  const server = new TestServer()
  const owner = await server.createUser()
  await server.request("POST", "/api/invites", owner.cookie, { email: "friend@example.com" })
  const friend = await server.createUser("friend@example.com")
  const id = await record(server, owner)
  const [device] = (await (await server.request("GET", "/api/devices", owner.token)).json()) as Device[]

  const list = (await (await server.request("GET", "/api/recordings", friend.token)).json()) as RecordingPage
  expect(list.recordings).toEqual([])
  for (const [method, path, body] of [
    ["GET", `/api/recordings/${id}`],
    ["GET", `/api/recordings/${id}/audio`],
    ["PUT", `/api/recordings/${id}/payload`, NEW_PAYLOAD],
    ["DELETE", `/api/recordings/${id}`],
    ["DELETE", `/api/devices/${device!.id}`],
  ] as const) {
    expect((await server.request(method, path, friend.token, body)).status).toBe(404)
  }
  expect((await server.request("GET", `/api/recordings/${id}/audio`, owner.token)).status).toBe(200)

  expect((await server.request("DELETE", `/api/recordings/${id}`, owner.token)).status).toBe(204)
  expect((await server.request("GET", `/api/recordings/${id}`, owner.token)).status).toBe(404)
  expect(server.blobs()).toEqual([])
})

test("should keep what a device sealed anew for a recording, and its audio", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const id = await record(server, user)
  const get = async () =>
    (await (await server.request("GET", `/api/recordings/${id}`, user.token)).json()) as RecordingSummary
  const before = await get()
  const put = (body: object) => server.request("PUT", `/api/recordings/${id}/payload`, user.token, body)
  expect((await put({ ...NEW_PAYLOAD, cleanupModel: "nobody/nothing" })).status).toBe(400)
  expect((await put({ ...NEW_PAYLOAD, payload: "not base64!" })).status).toBe(400)
  expect(await get()).toEqual(before)
  // An hour of talking in a script that needs three bytes for each letter.
  expect((await put({ ...NEW_PAYLOAD, payload: "A".repeat(4_000_000) })).status).toBe(204)
  expect((await put(NEW_PAYLOAD)).status).toBe(204)
  expect(await get()).toEqual({ ...before, ...NEW_PAYLOAD })
  expect(server.blobs()).toHaveLength(1)
})

test("should page through recordings, newest first", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const ids = [await record(server, user), await record(server, user), await record(server, user)]
  const page = async (query: string) =>
    (await (await server.request("GET", `/api/recordings?${query}`, user.token)).json()) as RecordingPage
  const first = await page("limit=2")
  expect(first.recordings.map((r) => r.id)).toEqual([ids[2]!, ids[1]!])
  const second = await page(`limit=2&before=${first.next}`)
  expect(second.recordings.map((r) => r.id)).toEqual([ids[0]!])
  expect(second.next).toBeNull()
  expect((await server.request("GET", "/api/recordings?limit=0", user.token)).status).toBe(400)
})

test("should set the public key once and refuse one that can't be sealed to", async () => {
  const server = new TestServer()
  const callback = await server.googleLogin(OWNER)
  const cookie = callback.headers.getSetCookie()[0]!.split(";")[0]!
  const put = async (bytes: Uint8Array) => {
    const publicKey = Buffer.from(bytes).toString("base64")
    return (await server.request("PUT", "/api/me/public-key", cookie, { publicKey })).status
  }
  const token = await server.pairDevice(cookie)
  const take = await server.openTake(token, { takeId: newTakeId() })
  expect((await take.waitFor("error")).code).toBe("no_public_key")

  expect(await put(new Uint8Array(31))).toBe(400)
  expect(await put(new Uint8Array(32))).toBe(400)
  expect(await put(new Uint8Array(32).fill(9))).toBe(204)
  expect(await put(new Uint8Array(32).fill(8))).toBe(409)
})

test("should merge settings and refuse unknown ones", async () => {
  const server = new TestServer()
  const { cookie } = await server.createUser()
  const patched = await server.request("PATCH", "/api/settings", cookie, { cleanupLevel: "light" })
  expect(await patched.json()).toEqual({
    ...DEFAULT_SETTINGS,
    transcriptionModel: "deepgram/nova-3",
    words: ["Threa"],
    cleanupLevel: "light",
  })
  expect((await server.request("PATCH", "/api/settings", cookie, { cleanupLevel: "zebra" })).status).toBe(400)
})

test("should keep both changes when two devices change the words at once", async () => {
  const server = new TestServer()
  const { cookie, token } = await server.createUser()
  const change = (credentials: string, body: object) => server.request("POST", "/api/words", credentials, body)
  await Promise.all([change(cookie, { add: [" Anna ", "Kubernetes"] }), change(token, { add: ["Bo"], remove: ["THREA"] })])
  const respelled = await change(token, { add: ["kubernetes"] })
  expect(respelled.status).toBe(200)
  const { words } = (await respelled.json()) as Settings
  expect(words.toSorted()).toEqual(["Anna", "Bo", "kubernetes"])

  const full = await change(cookie, { add: Array.from({ length: 98 }, (_, i) => `word ${i}`) })
  expect(full.status).toBe(400)
  expect(((await full.json()) as ApiError).error.code).toBe("too_many_words")
  expect((await change(cookie, { add: Array.from({ length: 97 }, (_, i) => `word ${i}`) })).status).toBe(200)
  // Room is made before it is used.
  expect((await change(cookie, { add: ["one more"], remove: ["Bo"] })).status).toBe(200)
  expect((await change(cookie, { add: ["x".repeat(51)] })).status).toBe(400)
  expect((await server.request("PATCH", "/api/settings", cookie, { words: [] })).status).toBe(400)
})

test("should keep what a lost device must not do to the browser session", async () => {
  const server = new TestServer()
  const callback = await server.googleLogin(OWNER)
  const cookie = callback.headers.getSetCookie()[0]!.split(";")[0]!
  const token = await server.pairDevice(cookie)
  const publicKey = Buffer.from(new Uint8Array(32).fill(9)).toString("base64")
  const requests = [
    ["PUT", "/api/me/public-key", { publicKey }, 204],
    ["GET", "/api/invites", undefined, 200],
    ["POST", "/api/invites", { email: "friend@example.com" }, 201],
    ["DELETE", "/api/invites/x", undefined, 404],
    ["GET", "/api/device/request?code=x", undefined, 404],
    ["POST", "/api/device/approve", { userCode: "x", allow: true }, 404],
  ] as const
  for (const [method, path, body, status] of requests) {
    expect((await server.request(method, path, token, body)).status).toBe(401)
    expect((await server.request(method, path, cookie, body)).status).toBe(status)
  }
})

test("should do nothing for a page of another account than the browser's", async () => {
  const server = new TestServer()
  const owner = await server.createUser()
  await server.request("POST", "/api/invites", owner.cookie, { email: "friend@example.com" })
  const callback = await server.googleLogin("friend@example.com")
  const friend = callback.headers.getSetCookie()[0]!.split(";")[0]!
  const start = (await (
    await server.request("POST", "/api/device/start", null, { name: "Mac", kind: "mac" })
  ).json()) as DeviceStart
  const requests = [
    ["PUT", "/api/me/public-key", { publicKey: Buffer.from(new Uint8Array(32).fill(9)).toString("base64") }],
    ["POST", "/api/device/approve", { userCode: start.userCode, allow: true }],
    ["POST", "/api/words", { add: ["zebra"] }],
    ["GET", "/api/recordings", undefined],
    ["POST", "/api/logout", undefined],
  ] as const
  for (const [method, path, body] of requests) {
    const res = await server.request(method, path, friend, body, { "x-sooth-user": owner.id })
    expect(res.status).toBe(409)
    expect(((await res.json()) as ApiError).error.code).toBe("account_changed")
    expect(res.headers.getSetCookie()).toEqual([])
  }
  const me = (await (await server.request("GET", "/api/me", friend)).json()) as Me
  expect(me).toMatchObject({ publicKey: null, settings: { words: [] } })
  const poll = await server.request("POST", "/api/device/poll", null, { deviceCode: start.deviceCode })
  expect(await poll.json()).toEqual({ status: "pending" })
  // A device's token can't change under it.
  const device = await server.request("GET", "/api/me", owner.token, undefined, { "x-sooth-user": me.id })
  expect(device.status).toBe(200)
})

test("should refuse device names that span lines", async () => {
  const server = new TestServer()
  const start = async (name: string) =>
    (await server.request("POST", "/api/device/start", null, { name, kind: "cli" })).status
  expect(await start("Åsa’s laptop 💻")).toBe(200)
  for (const character of ["\n", "\r", "\t", "\0", "\x1b", "\x85", "\u2028", "\u2029"]) {
    expect(await start(`Laptop${character}Allow it`)).toBe(400)
  }
})

test("should add security headers to every response and leave pages to the web hook", async () => {
  const server = new TestServer({ web: () => new Response("<p>hi", { headers: { "content-type": "text/html" } }) })
  await server.createUser()
  for (const path of ["/", "/healthz", "/api/me", "/login"]) {
    const res = await server.request("GET", path, null)
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'")
  }
  expect(await (await server.request("GET", "/history", null)).text()).toBe("<p>hi")
  expect((await server.request("GET", "/api/nope", null)).status).toBe(404)
})

test("should log what a signed-in device reports about itself, and nothing from anyone else", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const event = { at: 1_000, kind: "crash", detail: "java.lang.IllegalStateException\n  at Bubble.show" }
  const report = { app: "abc123", phone: "A phone", events: [event] }
  expect((await server.request("POST", "/api/diagnostics", user.token, report)).status).toBe(204)
  expect((await server.request("POST", "/api/diagnostics", null, report)).status).toBe(401)
  const tooLong = { ...report, events: [{ ...event, detail: "x".repeat(6_001) }] }
  expect((await server.request("POST", "/api/diagnostics", user.token, tooLong)).status).toBe(400)
  expect(server.logs.filter(({ event }) => event === "device_diagnostic").map(({ fields }) => fields)).toEqual([
    expect.objectContaining({ app: "abc123", phone: "A phone", ...event, at: "1970-01-01T00:00:01.000Z" }),
  ])
})
