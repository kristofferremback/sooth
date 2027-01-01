import { expect, onTestFinished, test } from "bun:test"
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Invite, Me, PersonUsage, RecordingPage, Waiting } from "@sooth/protocol"
import { createBlobs } from "@sooth/server/blobs"
import { connect } from "@sooth/server/db"
import { newTakeId, openLive, speak, TestServer, type TestUser } from "../../server/test/harness"
import { backUp, restore } from "../src/backup"

const FRIEND = "friend@example.com"
const HOUR = 60 * 60_000

async function dictate(server: TestServer, user: TestUser, takeId = newTakeId()): Promise<string> {
  const take = await server.openTake(user.token, { takeId })
  take.sendAudio(speak(1))
  take.send({ type: "finish", bytes: 3200 })
  await take.waitFor("saved")
  return takeId
}
async function read<T>(server: TestServer, path: string, credentials: string): Promise<T> {
  const res = await server.request("GET", path, credentials)
  expect(res.status).toBe(200)
  return (await res.json()) as T
}
const takeIds = async (server: TestServer, credentials: string) =>
  (await read<RecordingPage>(server, "/api/recordings", credentials)).recordings.map(({ id }) => id)

/** The job, with what it says. */
function backupOf(server: TestServer) {
  const blobs = createBlobs({ kind: "directory", path: server.blobDir })
  const folder = join(server.blobDir, "backups")
  return {
    async run(now = Date.now(), databaseUrl = server.databaseUrl): Promise<string[]> {
      const events: string[] = []
      // A connection tells what it has changed within ten seconds, or when it closes.
      await server.restart()
      await server.db`SELECT pg_stat_force_next_flush()`
      await Bun.sleep(100)
      await backUp(databaseUrl, blobs, (event) => void events.push(event), now)
      return events
    },
    dumps: () => readdirSync(folder).filter((name) => name.endsWith(".dump")),
    files: () => readdirSync(folder).map((name) => readFileSync(join(folder, name))),
    path: (name: string) => join(folder, name),
    /** Into a new database, which the server then starts on. */
    async restore(): Promise<void> {
      await server.stop()
      await server.db.unsafe("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
      await restore(server.databaseUrl, blobs, () => {})
      await server.start()
    },
  }
}

test("should bring everything back but what was deleted after the dump", async () => {
  const server = new TestServer({}, { FREE_MONTHLY_USD: "20" })
  const owner = await server.createUser()
  const friend = await server.createUser(FRIEND)
  const [kept, deleted] = [await dictate(server, owner), await dictate(server, owner)]
  await dictate(server, friend)
  await server.request("POST", "/api/invites", friend.cookie, { email: "x@example.com" })
  await server.request("POST", "/api/invites", owner.cookie, { email: "kept@example.com" })
  const res = await server.request("POST", "/api/invites", owner.cookie, { email: "withdrawn@example.com" })
  const { token: withdrawn } = (await res.json()) as Invite
  const backup = backupOf(server)
  await backup.run()
  const before = backup.dumps()[0]!
  const dump = readFileSync(backup.path(before))

  await server.request("DELETE", `/api/recordings/${deleted}`, owner.token)
  await server.request("DELETE", `/api/invites/${withdrawn}`, owner.cookie)
  await server.request("DELETE", "/api/me", friend.cookie)
  const live = await openLive(server, owner.token)
  live.ask(0)
  const { number } = (await live.next()).changes.at(-1)!
  expect(await backup.run()).toEqual(["backed_up"])
  // The older one is all there is left.
  for (const name of backup.dumps()) writeFileSync(backup.path(name), dump)

  await backup.restore()
  expect(await takeIds(server, owner.token)).toEqual([kept])
  expect((await server.request("GET", `/api/recordings/${deleted}`, owner.token)).status).toBe(404)
  expect((await server.request("GET", "/api/me", friend.token)).status).toBe(401)
  expect(await read<Invite[]>(server, "/api/invites", owner.cookie)).toMatchObject([{ email: "kept@example.com" }])
  const usage = await read<PersonUsage[]>(server, `/api/usage?from=0&to=${Date.now() + 1}`, owner.cookie)
  expect(usage.map(({ email }) => email).sort()).toEqual([null, "owner@example.com"].sort())

  // Devices hear about what is new, although they had more than the backup.
  const again = await openLive(server, owner.token)
  again.ask(number)
  await again.next()
  await dictate(server, owner, deleted)
  expect((await again.next()).changes).toMatchObject([{ take: { id: deleted } }])
  expect(await takeIds(server, owner.token)).toEqual([deleted, kept])
  expect(await backup.run()).toEqual(["backed_up", "restoring_works"])
})

test("should not bring back who was taken off the waitlist after the dump", async () => {
  const server = new TestServer()
  const owner = await server.createUser()
  for (const email of [FRIEND, "waiting@example.com"]) await server.googleLogin(email)
  const waitlist = () => read<Waiting[]>(server, "/api/waitlist", owner.cookie)
  const [gone, waiting] = await waitlist()
  const backup = backupOf(server)
  await backup.run()
  const dump = readFileSync(backup.path(backup.dumps()[0]!))
  await server.request("DELETE", `/api/waitlist/${gone!.id}`, owner.cookie)
  await backup.run()
  for (const name of backup.dumps()) writeFileSync(backup.path(name), dump)
  await backup.restore()
  expect(await waitlist()).toEqual([waiting!])
})

test("should do nothing when nothing changed, restore one a day, and keep two days", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  await read<Me>(server, "/api/me", user.token)
  const backup = backupOf(server)
  const start = Date.now()
  expect(await backup.run(start)).toEqual(["backed_up", "restoring_works"])
  await read<Me>(server, "/api/me", user.token)
  await server.request("POST", "/api/device/start", null, { name: "Phone", kind: "android" })
  await server.askForCode("someone@example.com")
  expect(await backup.run(start + HOUR)).toEqual(["nothing_new"])

  await dictate(server, user)
  expect(await backup.run(start + 2 * HOUR)).toEqual(["backed_up"])
  expect(await backup.run(start + 25 * HOUR)).toEqual(["restoring_works"])
  expect(await backup.run(start + 49 * HOUR)).toEqual(["nothing_new"])
  expect(backup.dumps()).toHaveLength(2)
  expect(await backup.run(start + 51 * HOUR)).toEqual(["nothing_new"])
  expect(backup.dumps()).toEqual([`${start + 2 * HOUR}.dump`])
  // However old it is, it has everything there is.
  expect(await backup.run(start + 999 * HOUR)).toEqual(["nothing_new"])
  expect(backup.dumps()).toHaveLength(1)
}, 15_000)

test("should keep nothing readable in a dump", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  await dictate(server, user)
  await server.request("POST", "/api/device/start", null, { name: "Zebra's phone", kind: "android" })
  await server.askForCode("someone@example.com")
  const backup = backupOf(server)
  await backup.run()
  const sql = Bun.spawn(["pg_restore", "--file=-", backup.path(backup.dumps()[0]!)], { stdout: "pipe" })
  const text = await new Response(sql.stdout).text()
  expect(text).toContain(user.id)
  const keys = await server.db<{ key: Uint8Array }[]>`SELECT key FROM keys`
  expect(keys).toHaveLength(2)
  for (const { key } of keys) expect(text).not.toContain(Buffer.from(key).toString("hex"))
  for (const personal of ["example.com", "Zebra", "Laptop", "medium", "100000"]) expect(text).not.toContain(personal)
})

test("should not replace a good backup with what is broken, empty or another database", async () => {
  const server = new TestServer()
  await server.createUser()
  const backup = backupOf(server)
  await backup.run()
  const files = backup.files()

  await server.db`DELETE FROM keys`
  await expect(backup.run()).rejects.toThrow("keys_missing")
  await server.db.unsafe("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
  await expect(backup.run()).rejects.toThrow("no_accounts")

  const name = `${new URL(server.databaseUrl).pathname.slice(1)}_other`
  await server.db.unsafe(`CREATE DATABASE ${name}`)
  onTestFinished(async () => {
    const outside = connect(Object.assign(new URL(server.databaseUrl), { pathname: "postgres" }).href)
    await outside.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
    await outside.end()
  })
  const other = Object.assign(new URL(server.databaseUrl), { pathname: name }).href
  await expect(backup.run(Date.now(), other)).rejects.toThrow("another_database")
  const blobs = createBlobs({ kind: "directory", path: server.blobDir })
  await expect(restore(server.databaseUrl, blobs, () => {})).rejects.toThrow("not_empty")
  expect(backup.files()).toEqual(files)
})

test("should restore when the keys are newer than the dump", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const kept = await dictate(server, user)
  const backup = backupOf(server)
  await backup.run()
  const lost = await dictate(server, user)
  await backup.run()
  rmSync(backup.path(backup.dumps().sort().at(-1)!))
  await backup.restore()
  expect(await takeIds(server, user.token)).toEqual([kept])
  await dictate(server, user, lost)
  expect(await takeIds(server, user.token)).toEqual([lost, kept])
  expect(await backup.run()).toEqual(["backed_up", "restoring_works"])
})

test("should say so when a backup can't be restored", async () => {
  const server = new TestServer({}, { FREE_MONTHLY_USD: "20" })
  await server.createUser()
  const backup = backupOf(server)
  const now = Date.now()
  await backup.run(now)
  const user = await server.createUser(FRIEND)
  await server.request("DELETE", "/api/me", user.cookie)
  await backup.run(now + HOUR)
  writeFileSync(backup.path(`${now + HOUR}.dump`), "not a dump")
  await expect(backup.run(now + 30 * HOUR)).rejects.toThrow("pg_restore_failed")
  await expect(backup.run(now + 99 * HOUR)).rejects.toThrow("pg_restore_failed")
  expect(backup.dumps()).toHaveLength(2)
  expect(await server.db`SELECT 1 FROM pg_database WHERE datname LIKE '%_test_of_backup'`).toHaveLength(0)
})
