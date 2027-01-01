import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { OWN_MODEL, type Invite, type Me, type PersonUsage, type Waiting } from "@sooth/protocol"
import { packRecording } from "@sooth/protocol/sealed-recording"
import { newTakeId, speak, TestServer, type TestUser } from "./harness"

const STRANGER = "stranger@example.com"
const HOUR = 60 * 60_000
const openServer = (dollars = "20") => new TestServer({}, { FREE_MONTHLY_USD: dollars })

async function startTake(server: TestServer, user: TestUser, takeId = newTakeId()) {
  const take = await server.openTake(user.token, { takeId })
  take.sendAudio(speak(1))
  return { take, takeId }
}
async function dictate(server: TestServer, user: TestUser): Promise<void> {
  const { take } = await startTake(server, user)
  take.send({ type: "finish", bytes: 3200 })
  await take.waitFor("saved")
}
const readMe = async (server: TestServer, { token }: TestUser) =>
  (await (await server.request("GET", "/api/me", token)).json()) as Me

function change(server: TestServer, sql: string, ...values: (string | number)[]): void {
  const db = new Database(join(server.dir, "sooth.db"))
  db.query(sql).run(...values)
  db.close()
}
/** Someone who talked this much, at this price, at that time. */
function pretend(server: TestServer, { id }: TestUser, audioMs: number, costUsd: number, at = Date.now()): void {
  change(
    server,
    `INSERT INTO usage (user_id, free, take_id, created_at, kind, model, audio_ms, input_tokens, output_tokens, cost_usd)
     SELECT id, NOT unlimited, 'take', ?, 'speech', 'deepgram/nova-3', ?, 0, 0, ? FROM users WHERE id = ?`,
    at,
    audioMs,
    costUsd,
    id,
  )
}

test("should give anyone a free hour a month, and no limit to whoever is invited", async () => {
  const server = openServer()
  const owner = await server.createUser()
  const stranger = await server.createUser(STRANGER)
  expect((await readMe(server, owner)).free).toBeNull()
  await dictate(server, stranger)
  const lastMonth = new Date()
  lastMonth.setUTCDate(0)
  pretend(server, stranger, HOUR, 0.4, lastMonth.getTime())
  const { free } = await readMe(server, stranger)
  expect(free).toMatchObject({ usedMs: 100, limitMs: HOUR })
  const renews = new Date(free!.renewsAt)
  expect([renews.getUTCDate(), renews.getUTCHours(), renews > new Date()]).toEqual([1, 0, true])

  const { take: going } = await startTake(server, stranger)
  await going.waitFor("ready")
  pretend(server, stranger, HOUR, 0.4)
  going.send({ type: "finish", bytes: 3200 })
  await going.waitFor("saved")
  const { take: refused } = await startTake(server, stranger)
  expect(await refused.waitFor("error")).toMatchObject({ code: "free_hour_used" })

  const res = await server.request("POST", "/api/invites", owner.cookie, { email: STRANGER })
  expect(((await res.json()) as Invite).email).toBe(STRANGER)
  await server.googleLogin(STRANGER)
  expect((await readMe(server, stranger)).free).toBeNull()
  await dictate(server, stranger)
})

test("should keep whoever isn't invited on a waitlist, once, until an owner invites them or takes them off", async () => {
  const server = openServer("0")
  const owner = await server.createUser()
  const read = async <T>(path: string) => (await (await server.request("GET", path, owner.cookie)).json()) as T
  for (const email of [STRANGER, "second@example.com", STRANGER]) {
    const refused = await server.googleLogin(email)
    expect([refused.status, await refused.json()]).toMatchObject([403, { error: { code: "on_waitlist" } }])
    expect(refused.headers.getSetCookie()).toEqual([])
  }
  const [stranger, second, ...others] = await read<Waiting[]>("/api/waitlist")
  expect([stranger!.email, second!.email, others]).toEqual([STRANGER, "second@example.com", []])
  expect([...server.workOs.users.keys()]).toEqual(["owner@example.com"])
  expect(JSON.stringify(server.logs)).not.toContain("@example.com")
  for (const file of ["sooth.db", "sooth.db-wal"]) {
    expect(readFileSync(join(server.dir, file), "latin1")).not.toContain(STRANGER)
  }

  await server.request("POST", "/api/invites", owner.cookie, { email: STRANGER })
  expect(await read<Waiting[]>("/api/waitlist")).toEqual([second!])
  const friend = await server.createUser(STRANGER)
  expect((await server.request("GET", "/api/waitlist", friend.cookie)).status).toBe(403)
  expect((await server.request("DELETE", `/api/waitlist/${second!.id}`, friend.cookie)).status).toBe(403)

  expect((await server.request("DELETE", `/api/waitlist/${second!.id}`, owner.cookie)).status).toBe(204)
  expect((await server.request("DELETE", `/api/waitlist/${second!.id}`, owner.cookie)).status).toBe(404)
  expect(await read<Waiting[]>("/api/waitlist")).toEqual([])
})

test("should let Google's test devices in without an invite, with nothing to spend", async () => {
  const server = openServer("0")
  const from = async (address: string, email: string) => (await server.googleLogin(email, "/", address)).status
  expect(await from("108.177.24.191", "robot@example.com")).toBe(302)
  expect(await from("2001:4860:1008:1::1", "robot6@example.com")).toBe(302)
  expect(await from("108.177.24.192", STRANGER)).toBe(403)
  expect(await from("not an address", STRANGER)).toBe(403)

  const robot = await server.createUser("robot@example.com")
  const { take } = await startTake(server, robot)
  expect(await take.waitFor("error")).toMatchObject({ code: "free_budget_used" })
})

test("should stop giving away time when that has cost what it may, also through accounts that are gone", async () => {
  const server = openServer("1")
  const owner = await server.createUser()
  const [first, second] = [await server.createUser(STRANGER), await server.createUser("second@example.com")]
  pretend(server, owner, HOUR, 5)
  await dictate(server, second)
  pretend(server, first, HOUR / 2, 1)
  expect((await server.request("DELETE", "/api/me", first.cookie)).status).toBe(204)
  const { take: refused } = await startTake(server, second)
  expect(await refused.waitFor("error")).toMatchObject({ code: "free_budget_used" })
  await dictate(server, owner)
})

test("should not take a recording that someone's own models made for a take that was let through", async () => {
  const server = openServer()
  const stranger = await server.createUser(STRANGER)
  pretend(server, stranger, HOUR, 0.4)
  const takeId = newTakeId()
  const models = { transcriptionModel: OWN_MODEL.id, cleanupModel: OWN_MODEL.id, cleanupLevel: "full" } as const
  const about = { createdAt: 1, durationMs: 0, payload: "AAAA", ...models }
  const uploaded = await fetch(`${server.baseUrl}/api/recordings/${takeId}`, {
    method: "PUT",
    headers: { authorization: `Bearer ${stranger.token}` },
    body: packRecording({ about, audio: new Uint8Array(9) }),
  })
  expect(uploaded.status).toBe(204)
  const { take } = await startTake(server, stranger, takeId)
  expect(await take.waitFor("error")).toMatchObject({ code: "free_hour_used" })
})

test("should let a take go on after a restart that began within the hour, up to an hour", async () => {
  const server = openServer()
  const stranger = await server.createUser(STRANGER)
  const { takeId, take } = await startTake(server, stranger)
  await take.waitFor("partial")
  await server.restart()
  pretend(server, stranger, HOUR / 2, 0.2, Date.now() - 1)
  pretend(server, stranger, HOUR / 2, 0.2, Date.now() - 1)
  change(server, "UPDATE usage SET id = -id WHERE take_id = 'take'")

  const other = await startTake(server, stranger)
  expect(await other.take.waitFor("error")).toMatchObject({ code: "free_hour_used" })
  const { take: again } = await startTake(server, stranger, takeId)
  again.send({ type: "finish", bytes: 3200 })
  await again.waitFor("saved")
  change(server, "UPDATE usage SET audio_ms = ? WHERE take_id = ?", HOUR, takeId)
  await server.restart()
  const { take: endless } = await startTake(server, stranger, takeId)
  expect(await endless.waitFor("error")).toMatchObject({ code: "free_hour_used" })
})

test("should stop tidying up for someone who makes it expensive, and still write what they say", async () => {
  const server = openServer()
  const owner = await server.createUser()
  const stranger = await server.createUser(STRANGER)
  for (const user of [stranger, owner]) pretend(server, user, 0, 2)
  const result = async (user: TestUser) => {
    const { take } = await startTake(server, user)
    take.send({ type: "finish", bytes: 3200 })
    return take.waitFor("result")
  }
  expect(await result(stranger)).toMatchObject({ text: "zebra1", cleanup: "failed" })
  expect(server.openRouter.requests).toHaveLength(0)
  expect(await result(owner)).toMatchObject({ text: "ZEBRA1", cleanup: "cleaned" })
  const again = (user: TestUser) => server.request("POST", "/api/tidy-up", user.token, { raw: "zebra1" })
  expect((await again(stranger)).status).toBe(403)
  expect((await again(owner)).status).toBe(200)
})

test("should delete an account with everything in it but what it cost", async () => {
  const server = openServer()
  const owner = await server.createUser()
  await server.request("POST", "/api/invites", owner.cookie, { email: STRANGER })
  const stranger = await server.createUser(STRANGER)
  await dictate(server, owner)
  await dictate(server, stranger)
  const { take: going } = await startTake(server, stranger)
  await going.waitFor("ready")
  expect((await server.request("DELETE", "/api/me", stranger.token)).status).toBe(401)
  expect((await server.request("DELETE", "/api/me", null)).status).toBe(401)

  server.workOs.status = 500
  expect((await server.request("DELETE", "/api/me", stranger.cookie)).status).toBe(502)
  expect((await server.request("GET", "/api/me", stranger.cookie)).status).toBe(200)
  server.workOs.status = 200
  const gone = await server.request("DELETE", "/api/me", stranger.cookie)
  expect(gone.status).toBe(204)
  expect(gone.headers.getSetCookie()[0]).toStartWith("sooth_session=;")
  await going.waitForClose()
  await going.until(() => server.blobs().length === 1)
  expect(server.blobs()[0]).toStartWith(owner.id)
  for (const credentials of [stranger.cookie, stranger.token]) {
    expect((await server.request("GET", "/api/me", credentials)).status).toBe(401)
  }

  const db = new Database(join(server.dir, "sooth.db"))
  const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all()
  const rows = JSON.stringify(tables.map(({ name }) => db.query(`SELECT * FROM ${name}`).all()))
  db.close()
  expect([...server.workOs.users.keys()]).toEqual(["owner@example.com"])
  expect(rows).toContain(owner.id)
  expect(rows).not.toContain(stranger.id)
  expect(rows).not.toContain(STRANGER)
  const usage = await server.request("GET", `/api/usage?from=0&to=${Date.now() + 1}`, owner.cookie)
  const people = (await usage.json()) as PersonUsage[]
  expect(people.map(({ email }) => email).sort()).toEqual([null, "owner@example.com"].sort())

  const again = await server.createUser(STRANGER)
  expect(again.id).not.toBe(stranger.id)
  expect((await readMe(server, again)).free).toMatchObject({ usedMs: 0 })
})

test("should leave no sound behind when an account goes while a take is being saved", async () => {
  const server = openServer()
  await server.createUser()
  const stranger = await server.createUser(STRANGER)
  const { take } = await startTake(server, stranger)
  take.send({ type: "finish", bytes: 3200 })
  await take.waitFor("result")
  await server.request("DELETE", "/api/me", stranger.cookie)
  await server.stop()
  expect(server.blobs()).toEqual([])
})

test("should remove the sound of a deleted account later when that couldn't be done at once", async () => {
  const server = openServer()
  const user = await server.createUser()
  await dictate(server, user)
  change(server, "INSERT INTO abandoned_blobs (key) SELECT audio_key FROM recordings")
  change(server, "DELETE FROM users")
  expect(server.blobs()).toHaveLength(1)
  await server.restart()
  for (let i = 0; i < 100 && server.blobs().length; i++) await Bun.sleep(10)
  expect(server.blobs()).toEqual([])
})
