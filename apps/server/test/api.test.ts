import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { join } from "node:path"
import { toBase64 } from "@sooth/crypto"
import type {
  ApiError,
  Change,
  Device,
  DeviceStart,
  Invite,
  LiveMessage,
  Me,
  NewPayload,
  Pieces,
  RecordingPage,
  RecordingSummary,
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

test("should sign in the same account by Google and by a code that was sent to the address", async () => {
  const server = new TestServer()
  const owner = await server.createUser()
  const flow = await server.askForCode("Owner@Example.com")
  expect(server.workOs.emails).toEqual([{ to: OWNER, code: "100000" }])

  const wrong = await server.enterCode(flow, "999999")
  expect([wrong.status, await wrong.json()]).toMatchObject([400, { error: { code: "bad_code" } }])
  expect(wrong.headers.getSetCookie()).toEqual([])
  const session = (await server.enterCode(flow, "100000")).headers.getSetCookie()[0]!.split(";")[0]!
  const me = (await (await server.request("GET", "/api/me", session)).json()) as Me
  expect(me).toMatchObject({ id: owner.id, email: OWNER })
  expect((await server.enterCode(flow, "100000")).status).toBe(400)
  expect([...server.workOs.users]).toEqual([[OWNER, true]])
  expect(JSON.stringify(server.logs)).not.toMatch(/owner@|100000|999999/i)

  const stranger = await server.askForCode("stranger@example.com")
  const refused = await server.enterCode(stranger, "100001")
  expect([refused.status, await refused.json()]).toMatchObject([403, { error: { code: "on_waitlist" } }])
  expect(refused.headers.getSetCookie()).toEqual([])
  expect(server.workOs.users.size).toBe(1)
})

test("should take a code only from the browser that asked for it, and only a few guesses", async () => {
  const server = new TestServer()
  const flow = await server.askForCode(OWNER)
  expect((await server.enterCode("sooth_code=other", "100000")).status).toBe(400)
  const elsewhere = { origin: "https://evil.example", cookie: flow }
  for (const [path, body] of [["/api/sign-in", { code: "100000" }], ["/api/sign-in/code", { email: OWNER }]] as const) {
    expect((await server.request("POST", path, null, body, elsewhere)).status).toBe(403)
  }
  for (let guess = 0; guess < 5; guess++) expect((await server.enterCode(flow, "999999")).status).toBe(400)
  const late = await server.enterCode(flow, "100000")
  expect(await late.json()).toMatchObject({ error: { code: "code_expired" } })
})

test("should end a code when its time is up or the server stops, and leave no unproven address at WorkOS", async () => {
  const server = new TestServer({ timing: { emailCodeMs: 50 } })
  const flow = await server.askForCode(OWNER)
  expect(server.workOs.users.size).toBe(1)
  await server.workOs.isEmpty()
  expect(await (await server.enterCode(flow, "100000")).json()).toMatchObject({ error: { code: "code_expired" } })

  const patient = new TestServer()
  await patient.createUser()
  for (const email of [OWNER, "someone@example.com"]) await patient.askForCode(email)
  const early = await patient.googleLogin("someone@example.com")
  expect([early.status, await early.json()]).toMatchObject([403, { error: { code: "unverified_email" } }])
  await patient.stop()
  expect([...patient.workOs.users.keys()]).toEqual([OWNER])
})

test("should let someone use their newest code after an older one has expired", async () => {
  const server = new TestServer({ timing: { emailCodeMs: 400 } })
  await server.askForCode(OWNER)
  await Bun.sleep(250)
  const newest = await server.askForCode(OWNER)
  await Bun.sleep(250)
  expect((await server.enterCode(newest, "100001")).status).toBe(204)
})

test("should only let someone back in from WorkOS whom Google signed in and whose address is proven", async () => {
  const server = new TestServer()
  server.workOs.method = "Password"
  const password = await server.googleLogin(OWNER)
  expect([password.status, password.headers.getSetCookie()]).toEqual([502, []])

  server.workOs.method = "GoogleOAuth"
  server.workOs.users.set(OWNER, false)
  expect((await server.googleLogin(OWNER)).status).toBe(403)
  await server.workOs.isEmpty()
})

test("should send an inbox and a visitor only a few codes a day, and say when WorkOS doesn't answer", async () => {
  const server = new TestServer()
  const ask = (email: string, visitor = "192.0.2.1") =>
    server.request("POST", "/api/sign-in/code", null, { email }, { "x-real-ip": visitor })
  expect((await ask("not an address")).status).toBe(400)
  expect((await ask("someone@nowhere.invalid")).status).toBe(400)
  server.workOs.status = 500
  expect((await ask(OWNER)).status).toBe(502)
  server.workOs.status = 200
  for (let sent = 0; sent < 10; sent++) expect((await ask(`owner+${sent}@example.com`)).status).toBe(204)
  expect((await ask(OWNER, "192.0.2.2")).status).toBe(429)
  for (let sent = 0; sent < 10; sent++) expect((await ask(`friend${sent}@example.com`)).status).toBe(204)
  expect((await ask("friend@example.com")).status).toBe(429)
  expect((await ask("friend@example.com", "192.0.2.2")).status).toBe(204)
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
  expect(await location("/app/device?code=ABCD-1234")).toBe("/app/device?code=ABCD-1234")
  expect(await location("https://evil.example/x")).toBe("/app")
  expect(await location("/\\evil.example")).toBe("/app")
  expect(await location("/.//evil.example/x")).toBe("/app")
  expect(await location("/.//host//evil.example/x")).toBe("/app")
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
    const res = await fetch(`${server.baseUrl}/api/logout`, { method: "POST", headers })
    expect(res.status).toBe(403)
  }
})

test("should return the device token and the sealed key exactly once when the request is approved", async () => {
  const server = new TestServer()
  const { id, cookie, token, identity } = await server.createUser()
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
    server.request("POST", "/api/device/approve", credentials, { userCode: typed, allow: true, sealedKey: "c2VhbGVk" })
  expect((await approve(token)).status).toBe(401)
  expect((await approve(cookie)).status).toBe(204)
  expect((await approve(cookie)).status).toBe(404)

  expect(await poll()).toEqual({
    status: "approved",
    token: expect.stringMatching(/^sooth_/),
    userId: id,
    email: OWNER,
    publicKey: toBase64(identity.publicKey),
    sealedKey: "c2VhbGVk",
  })
  expect(await poll()).toEqual({ status: "expired" })
})

test("should tell the device when its request is denied", async () => {
  const server = new TestServer()
  const { cookie } = await server.createUser()
  const res = await server.request("POST", "/api/device/start", null, { name: "Mac", kind: "mac" })
  const { userCode, deviceCode } = (await res.json()) as DeviceStart
  await server.request("POST", "/api/device/approve", cookie, { userCode, allow: false, sealedKey: null })
  const poll = await server.request("POST", "/api/device/poll", null, { deviceCode })
  expect(await poll.json()).toEqual({ status: "denied" })
})

test("should pass a sealed key between two browsers of one account, and no token", async () => {
  const server = new TestServer()
  const { cookie } = await server.createUser()
  await server.request("POST", "/api/invites", cookie, { email: "friend@example.com" })
  const friend = await server.createUser("friend@example.com")
  const res = await server.request("POST", "/api/device/start", cookie, { name: "Firefox on Linux", kind: "browser" })
  const { userCode, deviceCode } = (await res.json()) as DeviceStart
  const answer = async (credentials: string, sealedKey: string | null) =>
    (await server.request("POST", "/api/device/approve", credentials, { userCode, allow: true, sealedKey })).status
  expect((await server.request("GET", `/api/device/request?code=${userCode}`, friend.cookie)).status).toBe(404)
  expect(await answer(friend.cookie, "ZnJpZW5k")).toBe(404)
  expect(await answer(cookie, null)).toBe(400)
  expect(await answer(cookie, "c2VhbGVk")).toBe(204)
  const poll = await server.request("POST", "/api/device/poll", null, { deviceCode })
  expect(await poll.json()).toEqual({ status: "unlocked", sealedKey: "c2VhbGVk" })
  expect(await (await server.request("GET", "/api/devices", cookie)).json()).toHaveLength(1)
})

test("should keep each account's locked copies of its key", async () => {
  const server = new TestServer()
  const { cookie } = await server.createUser()
  await server.request("POST", "/api/invites", cookie, { email: "friend@example.com" })
  const friend = await server.createUser("friend@example.com")
  const hasPasskey = async () => ((await (await server.request("GET", "/api/me", cookie)).json()) as Me).hasPasskey
  const list = async (credentials: string) => (await server.request("GET", "/api/passkeys", credentials)).json()
  expect(await hasPasskey()).toBe(false)
  const passkey = { id: "cGFzc2tleQ", name: "Chrome on Android", lockedKey: "c2VhbGVk" }
  expect((await server.request("POST", "/api/passkeys", cookie, passkey)).status).toBe(204)
  expect(await hasPasskey()).toBe(true)
  expect(await list(cookie)).toEqual([{ ...passkey, createdAt: expect.any(Number) }])
  expect(await list(friend.cookie)).toEqual([])
  expect((await server.request("DELETE", `/api/passkeys/${passkey.id}`, friend.cookie)).status).toBe(404)
  expect((await server.request("DELETE", `/api/passkeys/${passkey.id}`, cookie)).status).toBe(204)
  expect(await hasPasskey()).toBe(false)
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

test("should let a signed-in browser send a take, and no other website through it", async () => {
  const server = new TestServer()
  const { cookie } = await server.createUser()
  const connect = async (origin: string) =>
    (
      await fetch(`${server.baseUrl}/api/take`, {
        headers: {
          cookie,
          origin,
          upgrade: "websocket",
          connection: "upgrade",
          "sec-websocket-version": "13",
          "sec-websocket-key": btoa("0123456789abcdef"),
        },
      })
    ).status
  expect(await connect(server.baseUrl)).toBe(101)
  expect(await connect("https://elsewhere.example")).toBe(403)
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
  // Every word and screen term there can be, but not more than was said in a tenth of a second.
  expect((await put({ ...NEW_PAYLOAD, payload: "A".repeat(100_000) })).status).toBe(204)
  expect((await put({ ...NEW_PAYLOAD, payload: "A".repeat(200_000) })).status).toBe(413)
  // One that doesn't say how much it is.
  const endless = new ReadableStream({ pull: (stream) => stream.enqueue(new Uint8Array(1024 * 1024).fill(32)) })
  const tooMuch = await fetch(`${server.baseUrl}/api/recordings/${id}/payload`, {
    method: "PUT",
    headers: { authorization: `Bearer ${user.token}`, connection: "close" },
    body: endless,
  })
  expect(tooMuch.status).toBe(413)
  expect((await put(NEW_PAYLOAD)).status).toBe(204)
  expect(await get()).toEqual({ ...before, ...NEW_PAYLOAD, number: before.number + 2 })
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

test("should keep pieces, give only what changed since, and refuse a change that missed another", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const { pieces } = user.identity
  const [first, second] = [await pieces.idOf("first"), await pieces.idOf("second")]
  const write = (id: string, body: object) => server.request("PUT", `/api/pieces/${id}`, user.token, body)
  const after = async (number: number) =>
    (await (await server.request("GET", `/api/pieces?after=${number}`, user.cookie)).json()) as Pieces
  const content = await pieces.seal(first, 1, "Åsa")
  expect((await write(first, { version: 1, content })).status).toBe(204)
  expect((await write(second, { version: 1, content: "c2VhbGVk" })).status).toBe(204)
  const all = await after(0)
  expect(all.pieces.map(({ id }) => id)).toEqual([first, second])
  expect(await pieces.open(first, 1, all.pieces[0]!.content!)).toBe("Åsa")

  for (const version of [1, 3]) {
    const refused = await write(first, { version, content })
    expect(refused.status).toBe(409)
    expect(((await refused.json()) as ApiError).error.code).toBe("piece_changed")
  }
  expect((await write(first, { version: 2, content: null })).status).toBe(204)
  expect(await after(all.number)).toEqual({ number: all.number + 1, pieces: [{ id: first, version: 2, content: null }] })
  expect((await after(all.number + 1)).pieces).toEqual([])

  expect((await write("short", { version: 1, content })).status).toBe(400)
  expect((await write(second, { version: 2, content: "not base64!" })).status).toBe(400)
  expect((await write(second, { version: 2, content: "A".repeat(100_000) })).status).toBe(400)
})

test("should send a device what it missed, then each change as it happens, and nothing of anyone else", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  await server.request("POST", "/api/invites", user.cookie, { email: "friend@example.com" })
  const friend = await server.createUser("friend@example.com")
  const id = (i: number) => String(i).padStart(22, "0")
  const write = (user: TestUser, i: number, version = 1) =>
    server.request("PUT", `/api/pieces/${id(i)}`, user.token, { version, content: "c2VhbGVk" })
  // More than go in one message.
  for (let i = 1; i <= 101; i++) await write(user, i)
  const live = await openLive(server, user.token)
  live.ask(0)
  expect((await live.next()).more).toBe(true)
  live.ask(100)
  expect(await live.next()).toMatchObject({ changes: [{ number: 101, piece: { id: id(101) } }], more: false })

  await write(friend, 1)
  await write(user, 1, 2)
  expect(await live.next()).toMatchObject({ changes: [{ number: 102, kind: "piece", piece: { id: id(1), version: 2 } }] })
  const takeId = await record(server, user)
  expect(await live.next()).toMatchObject({ changes: [{ number: 103, kind: "take", take: { id: takeId } }] })
  await server.request("DELETE", `/api/recordings/${takeId}`, user.token)
  const deleted = { number: 104, kind: "deletedTake", id: takeId }
  expect(await live.next()).toMatchObject({ changes: [deleted] })

  const late = await openLive(server, user.cookie)
  late.ask(102)
  expect((await late.next()).changes).toEqual([deleted as Change])
})

test("should cut off a live device that is signed out, and refuse a live page of another site", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const live = await openLive(server, user.token)
  const [device] = (await (await server.request("GET", "/api/devices", user.token)).json()) as Device[]
  await server.request("DELETE", `/api/devices/${device!.id}`, user.cookie)
  await live.closed
  expect(openLive(server, user.token)).rejects.toThrow()
  expect(openLive(server, user.cookie, "https://evil.example")).rejects.toThrow()
  await openLive(server, user.cookie)
})

test("should cut off every page of a browser that signs out, and no device", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const page = await openLive(server, user.cookie)
  const device = await openLive(server, user.token)
  await server.request("POST", "/api/logout", user.cookie)
  await page.closed
  device.ask(0)
  expect((await device.next()).type).toBe("changes")
})

/** Leaves out the messages that only say that the server is there. */
async function openLive(server: TestServer, credentials: string, origin = server.baseUrl) {
  const headers = credentials.startsWith("sooth_session=")
    ? { origin, cookie: credentials }
    : { authorization: `Bearer ${credentials}` }
  const ws = new WebSocket(`${server.baseUrl}/api/live`, { headers } as never)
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
    ["POST", "/api/device/approve", { userCode: "x", allow: true, sealedKey: null }, 404],
    ["GET", "/api/passkeys", undefined, 200],
    ["POST", "/api/passkeys", { id: "x", name: "Chrome", lockedKey: "c2VhbGVk" }, 204],
    ["DELETE", "/api/passkeys/x", undefined, 204],
    ["POST", "/api/device/start", { name: "Chrome", kind: "browser" }, 200],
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
    ["POST", "/api/device/approve", { userCode: start.userCode, allow: true, sealedKey: null }],
    ["PUT", `/api/pieces/${"a".repeat(22)}`, { version: 1, content: "c2VhbGVk" }],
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
  expect(me).toMatchObject({ publicKey: null })
  expect(await (await server.request("GET", "/api/pieces", friend)).json()).toEqual({ number: 0, pieces: [] })
  const poll = await server.request("POST", "/api/device/poll", null, { deviceCode: start.deviceCode })
  expect(await poll.json()).toEqual({ status: "pending" })
  // A device's token can't change under it.
  const device = await server.request("GET", "/api/me", owner.token, undefined, { "x-sooth-user": me.id })
  expect(device.status).toBe(200)
})

test("should tell anyone the newest version, and ask for it once for everyone", async () => {
  const latest = async (server: TestServer) => (await server.request("GET", "/api/latest-version", null)).json()
  const server = new TestServer()
  server.releases.latest = "0.10.2"
  const newest = { version: "0.10.2", url: new URL("download/v0.10.2/sooth.zip", server.releases.url).href }
  expect(await Promise.all([latest(server), latest(server)])).toEqual([newest, newest])
  expect(server.releases.asked).toBe(1)

  const unreleased = new TestServer()
  expect(await latest(unreleased)).toEqual({ version: null, url: null })
  unreleased.releases.stop()
  await unreleased.restart()
  expect(await latest(unreleased)).toEqual({ version: null, url: null })
  expect(unreleased.logs.map(({ event }) => event)).toContain("latest_version_failed")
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
