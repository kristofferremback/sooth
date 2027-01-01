import { expect, test } from "bun:test"
import type { Invite, Me, RecordingPage, Waiting } from "@sooth/protocol"
import { connect } from "../src/db"
import { newTakeId, openLive, OWNER, speak, TestServer, type TestUser } from "./harness"

const FRIEND = "friend@example.com"
const STRANGER = "stranger@example.com"

/** With an account that one of them made. */
async function startTwo(env: Record<string, string> = {}) {
  const first = new TestServer({}, env)
  const user = await first.createUser()
  return { first, second: await first.another(), user }
}
const pieceId = (i: number) => String(i).padStart(22, "0")
const write = (server: TestServer, { token }: TestUser, i: number, version = 1) =>
  server.request("PUT", `/api/pieces/${pieceId(i)}`, token, { version, content: "c2VhbGVk" })

test("should tell what changes on one server to whoever is connected to another, in order", async () => {
  const { first, second, user } = await startTwo()
  const live = await openLive(second, user.token)
  live.ask(0)
  expect((await live.next()).changes).toEqual([])
  await Promise.all(Array.from({ length: 40 }, (_, i) => write(i % 2 ? first : second, user, i)))
  const numbers: number[] = []
  while (numbers.length < 40) numbers.push(...(await live.next()).changes.map(({ number }) => number))
  expect(numbers).toEqual(Array.from({ length: 40 }, (_, i) => i + 1))
})

test("should save a take on one server that began on another", async () => {
  const { first, second, user } = await startTwo()
  const start = { takeId: newTakeId() }
  const begun = await first.openTake(user.token, start)
  begun.sendAudio(speak(1))
  await begun.waitFor("partial")
  await first.stop()
  const take = await second.openTake(user.token, start)
  take.sendAudio(speak(1, 2))
  take.send({ type: "finish", bytes: 6400 })
  await take.waitFor("saved")
  const page = (await (await second.request("GET", "/api/recordings", user.token)).json()) as RecordingPage
  expect(page.recordings.map(({ id }) => id)).toEqual([start.takeId])
})

test("should save a take once when two servers have it", async () => {
  const { first, second, user } = await startTwo()
  const start = { takeId: newTakeId() }
  await Promise.all(
    [first, second].map(async (server) => {
      const take = await server.openTake(user.token, start)
      take.sendAudio(speak(1))
      take.send({ type: "finish", bytes: 3200 })
      await take.waitFor("saved")
    }),
  )
  const page = (await (await first.request("GET", "/api/recordings", user.token)).json()) as RecordingPage
  expect(page.recordings.map(({ id, number }) => [id, number])).toEqual([[start.takeId, 1]])
  expect(first.blobs()).toHaveLength(1)
})

test("should let only one of two devices change a piece at the same time", async () => {
  const { first, second, user } = await startTwo()
  const answers = await Promise.all([first, second, first, second].map((server) => write(server, user, 1)))
  expect(answers.map(({ status }) => status).sort()).toEqual([204, 409, 409, 409])
})

test("should cut off on every server whoever signs out or deletes their account", async () => {
  const { first, second, user } = await startTwo({ FREE_MONTHLY_USD: "20" })
  const stranger = await first.createUser(STRANGER)
  const [page, device] = [await openLive(second, user.cookie), await openLive(second, user.token)]
  await first.request("POST", "/api/logout", user.cookie)
  await page.closed
  device.ask(0)
  await device.next()

  const live = await openLive(second, stranger.token)
  const take = await second.openTake(stranger.token, { takeId: newTakeId() })
  take.sendAudio(speak(1))
  await take.waitFor("ready")
  expect((await first.request("DELETE", "/api/me", stranger.cookie)).status).toBe(204)
  await Promise.all([live.closed, take.waitForClose()])
  expect((await second.request("GET", "/api/me", stranger.token)).status).toBe(401)
})

test("should keep nothing of an account that is deleted while it saves", async () => {
  const { first, second } = await startTwo({ FREE_MONTHLY_USD: "20" })
  const stranger = await first.createUser(STRANGER)
  const takes = await Promise.all(
    Array.from({ length: 3 }, async () => {
      const take = await second.openTake(stranger.token, { takeId: newTakeId() })
      take.sendAudio(speak(1))
      take.send({ type: "finish", bytes: 3200 })
      return take
    }),
  )
  await takes[0]!.waitFor("result")
  expect((await first.request("DELETE", "/api/me", stranger.cookie)).status).toBe(204)
  await Promise.all(takes.map((take) => take.until(() => take.closedWith ?? take.find("saved"))))
  await second.stop()
  await first.restart()
  while ((await first.db`SELECT 1 FROM abandoned_blobs`).length) await Bun.sleep(20)
  expect(first.blobs()).toEqual([])
  expect(await first.stored()).not.toContain(stranger.id)
})

test("should sign in with a code from another server, and make one account and one place on the waitlist", async () => {
  const { first, second, user } = await startTwo()
  const flow = await first.askForCode(OWNER)
  const session = (await second.enterCode(flow, "100000")).headers.getSetCookie()[0]!.split(";")[0]!
  expect(((await (await first.request("GET", "/api/me", session)).json()) as Me).id).toBe(user.id)

  await Promise.all([first, second, first, second].map((server) => server.googleLogin(STRANGER)))
  const waiting = (await (await second.request("GET", "/api/waitlist", user.cookie)).json()) as Waiting[]
  expect(waiting.map(({ email }) => email)).toEqual([STRANGER])
  for (const server of [first, second]) {
    await server.request("POST", "/api/invites", user.cookie, { email: FRIEND })
  }
  expect((await (await first.request("GET", "/api/invites", user.cookie)).json()) as Invite[]).toHaveLength(1)
  const signIns = await Promise.all([first, second, first, second].map((server) => server.googleLogin(FRIEND)))
  expect(signIns.map(({ status }) => status)).toEqual([302, 302, 302, 302])
  expect(await first.db`SELECT 1 FROM users`).toHaveLength(2)
})

test("should allow no more guesses or codes because there are several servers", async () => {
  const { first, second } = await startTwo()
  const flow = await first.askForCode(OWNER)
  const turns = (count: number) => Array.from({ length: count }, (_, i) => (i % 2 ? first : second))
  const guesses = await Promise.all(turns(12).map(async (server) => (await server.enterCode(flow, "999999")).json()))
  const wrong = (guesses as { error: { code: string } }[]).filter(({ error }) => error.code === "bad_code")
  expect(wrong).toHaveLength(5)
  const asked = await Promise.all(
    turns(14).map((server, i) =>
      server.request("POST", "/api/sign-in/code", null, { email: `owner+${i}@example.com` }),
    ),
  )
  expect(asked.filter(({ status }) => status === 204)).toHaveLength(9)
})

test("should hand out the token of a new device once", async () => {
  const { first, second, user } = await startTwo()
  const res = await first.request("POST", "/api/device/start", null, { name: "Phone", kind: "android" })
  const { deviceCode, userCode } = (await res.json()) as { deviceCode: string; userCode: string }
  await second.request("POST", "/api/device/approve", user.cookie, { userCode, allow: true, sealedKey: null })
  const polls = await Promise.all(
    [first, second, first, second].map(async (server) => {
      return (await (await server.request("POST", "/api/device/poll", null, { deviceCode })).json()) as {
        status: string
      }
    }),
  )
  expect(polls.map(({ status }) => status).sort()).toEqual(["approved", "expired", "expired", "expired"])
  for (const poll of polls) if ("token" in poll) first.tokens.push(String(poll.token))
})

test("should give back what was said while the database was away, and then send everyone back for what they missed", async () => {
  const { first, second, user } = await startTwo({ FREE_MONTHLY_USD: "20" })
  const stranger = await first.createUser(STRANGER)
  const take = await first.openTake(stranger.token, { takeId: newTakeId() })
  take.sendAudio(speak(1))
  await take.waitFor("partial")
  const live = await openLive(second, user.token)
  live.ask(0)
  await live.next()

  const name = new URL(first.databaseUrl).pathname.slice(1)
  const outside = connect(Object.assign(new URL(first.databaseUrl), { pathname: "postgres" }).href)
  await outside.unsafe(`ALTER DATABASE ${name} ALLOW_CONNECTIONS false`)
  await outside`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ${name}`
  take.send({ type: "finish", bytes: 3200 })
  expect((await take.waitFor("result")).cleanup).toBe("failed")
  await Bun.sleep(1_500)
  expect((await first.request("GET", "/healthz", null)).status).toBe(500)
  await outside.unsafe(`ALTER DATABASE ${name} ALLOW_CONNECTIONS true`)
  await outside.end()
  await live.closed

  expect((await write(first, user, 1)).status).toBe(204)
  const back = await openLive(second, user.token)
  back.ask(0)
  expect((await back.next()).changes).toMatchObject([{ number: 1 }])
  await write(first, user, 2)
  expect((await back.next()).changes).toMatchObject([{ number: 2 }])
}, 15_000)

test("should give back what was said when the database doesn't answer", async () => {
  const first = new TestServer({ timing: { cleanupLiveMs: 300, cleanupFinalMs: 300 } }, { FREE_MONTHLY_USD: "20" })
  const stranger = await first.createUser(STRANGER)
  const take = await first.openTake(stranger.token, { takeId: newTakeId() })
  take.sendAudio(speak(1))
  await take.waitFor("partial")
  await first.db.begin(async (tx) => {
    await tx`LOCK TABLE usage`
    take.send({ type: "finish", bytes: 3200 })
    expect((await take.waitFor("result")).cleanup).toBe("failed")
  })
})

test("should not save on one server what was cancelled on another", async () => {
  const { first, second, user } = await startTwo()
  const start = { takeId: newTakeId() }
  const take = await first.openTake(user.token, start)
  take.sendAudio(speak(1))
  await first.db.begin(async (tx) => {
    await tx`SELECT 1 FROM users FOR UPDATE`
    take.send({ type: "finish", bytes: 3200 })
    await take.waitFor("result")
    const again = await second.openTake(user.token, start)
    await again.waitFor("ready")
    again.send({ type: "cancel" })
    await Promise.all([take.waitForClose(), again.waitForClose()])
  })
  await first.stop()
  expect(await second.db`SELECT 1 FROM recordings`).toHaveLength(0)
  expect(second.blobs()).toEqual([])
})

test("should tell a device nothing that was signed out while it connected", async () => {
  const { first, user } = await startTwo()
  const live = await openLive(first, user.token)
  await first.db`DELETE FROM devices`
  live.ask(0)
  await live.closed
})

test("should start two servers at once on an empty database", async () => {
  const server = new TestServer()
  await server.stop()
  await server.db.unsafe("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
  await Promise.all([server.start(), server.another()])
  await server.createUser()
})
