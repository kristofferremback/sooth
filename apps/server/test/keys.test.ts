import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Invite, Me, Passkey, PersonUsage, RecordingPage, Waiting } from "@sooth/protocol"
import { signSession } from "../src/auth"
import type { Blobs } from "../src/blobs"
import { openLocalDatabase } from "../src/db"
import { Keys } from "../src/keys"
import { newTakeId, SECRETS, speak, TestServer, type TestUser } from "./harness"

const FRIEND = "friend@example.com"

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

async function until(check: () => unknown): Promise<void> {
  const deadline = Date.now() + 4_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${check}`)
    await Bun.sleep(5)
  }
}
/** The ids of the keys that have a copy in the blob storage. */
function copies(server: TestServer): string[] {
  const folder = join(server.blobDir, "keys")
  if (!existsSync(folder)) return []
  const entries = readdirSync(folder, { recursive: true, withFileTypes: true })
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1, -".key".length))
    .sort()
}
function localKeys(server: TestServer): string[] {
  const local = new Database(join(server.dir, "local.db"))
  const rows = local.query<{ id: string }, []>("SELECT id FROM keys ORDER BY id").all()
  local.close()
  return rows.map(({ id }) => id)
}

/** What a backup is: the whole database at this moment, and nothing else. */
function backUp(server: TestServer): string {
  const path = join(server.dir, "backup.db")
  rmSync(path, { force: true })
  const db = new Database(join(server.dir, "sooth.db"))
  db.query("VACUUM INTO ?").run(path)
  db.close()
  return path
}
/** Starts on a new machine, which only has the backup. */
async function restore(server: TestServer, backup: string): Promise<void> {
  await server.stop()
  for (const file of ["sooth.db", "sooth.db-wal", "sooth.db-shm", "local.db"]) {
    rmSync(join(server.dir, file), { force: true })
  }
  copyFileSync(backup, join(server.dir, "sooth.db"))
  await server.start()
}

test("should keep nothing personal readable in the database", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const takeId = await dictate(server, user)
  const passkey = { id: "passkey", name: "Zebra's laptop", lockedKey: Buffer.from("zebra key").toString("base64") }
  expect((await server.request("POST", "/api/passkeys", user.cookie, passkey)).status).toBe(204)
  await server.request("POST", "/api/invites", user.cookie, { email: FRIEND })
  await server.request("POST", "/api/device/start", null, { name: "Zebra's phone", kind: "android" })

  expect(await read<Passkey[]>(server, "/api/passkeys", user.cookie)).toMatchObject([passkey])
  expect(await read<Invite[]>(server, "/api/invites", user.cookie)).toMatchObject([{ email: FRIEND }])
  expect(await read<{ name: string }[]>(server, "/api/devices", user.token)).toMatchObject([{ name: "Laptop" }])

  const { payload } = await read<{ payload: string }>(server, `/api/recordings/${takeId}`, user.token)
  const personal = ["owner@example.com", FRIEND, "Zebra", "zebra", "Laptop", payload, "createdAt", "medium"]
  for (const file of ["sooth.db", "sooth.db-wal"]) {
    const bytes = readFileSync(join(server.dir, file))
    for (const text of personal) {
      for (const encoding of ["latin1", "base64"] as const)
        expect(bytes.includes(Buffer.from(text, encoding))).toBe(false)
    }
  }
})

test("should bring everything back on a new machine but what was deleted after the backup", async () => {
  const server = new TestServer({}, { FREE_MONTHLY_USD: "20" })
  const owner = await server.createUser()
  const friend = await server.createUser(FRIEND)
  const [kept, deleted] = [await dictate(server, owner), await dictate(server, owner)]
  await dictate(server, friend)
  await server.request("POST", "/api/invites", friend.cookie, { email: "x@example.com" })
  await server.request("POST", "/api/invites", owner.cookie, { email: "kept@example.com" })
  const res = await server.request("POST", "/api/invites", owner.cookie, { email: "withdrawn@example.com" })
  const { token: withdrawn } = (await res.json()) as Invite
  const backup = backUp(server)

  await server.request("DELETE", `/api/recordings/${deleted}`, owner.token)
  await server.request("DELETE", `/api/invites/${withdrawn}`, owner.cookie)
  await server.request("DELETE", "/api/me", friend.cookie)
  const left = localKeys(server)
  expect(left).toHaveLength(3)
  expect(left).toContain(`${owner.id}/${kept}`)
  await until(() => copies(server).length === 3)
  expect(copies(server)).toEqual(left)

  await restore(server, backup)
  expect(localKeys(server)).toEqual(left)
  expect(await takeIds(server, owner.token)).toEqual([kept])
  expect((await server.request("GET", `/api/recordings/${deleted}`, owner.token)).status).toBe(404)
  expect((await server.request("GET", "/api/me", friend.token)).status).toBe(401)
  expect((await server.request("GET", "/api/me", friend.cookie)).status).toBe(401)
  expect(await read<Invite[]>(server, "/api/invites", owner.cookie)).toMatchObject([{ email: "kept@example.com" }])
  // Its device may not know that it's gone.
  await dictate(server, owner, deleted)
  expect(await takeIds(server, owner.token)).toEqual([deleted, kept])
  const usage = await read<PersonUsage[]>(server, `/api/usage?from=0&to=${Date.now() + 1}`, owner.cookie)
  expect(usage.map(({ email }) => email).sort()).toEqual([null, "owner@example.com"].sort())

  const again = await server.createUser(FRIEND)
  expect(again.id).not.toBe(friend.id)
  expect(await takeIds(server, again.token)).toEqual([])
})

test("should not bring back who was taken off the waitlist after the backup", async () => {
  const server = new TestServer()
  const owner = await server.createUser()
  for (const email of [FRIEND, "waiting@example.com"]) await server.googleLogin(email)
  const waitlist = () => read<Waiting[]>(server, "/api/waitlist", owner.cookie)
  const [gone, waiting] = await waitlist()
  const backup = backUp(server)
  await server.request("DELETE", `/api/waitlist/${gone!.id}`, owner.cookie)
  await until(() => copies(server).length === 2)
  await restore(server, backup)
  expect(await waitlist()).toEqual([waiting!])
})

test("should copy and delete keys later when the storage was down, also after a restart", async () => {
  const server = new TestServer()
  const inTheWay = join(server.blobDir, "keys")
  await server.request("GET", "/healthz", null)
  mkdirSync(server.blobDir, { recursive: true })
  writeFileSync(inTheWay, "in the way")
  const user = await server.createUser()
  const [kept, deleted] = [await dictate(server, user), await dictate(server, user)]
  await until(() => server.logs.some(({ event }) => event === "key_copy_failed"))
  rmSync(inTheWay)
  await until(() => copies(server).length === 3)

  await server.stop()
  rmSync(join(inTheWay, user.id, `${deleted}.key`))
  // Can't be deleted as a file.
  await Bun.write(join(inTheWay, user.id, `${deleted}.key`, "in the way"), "")
  await server.start()
  expect((await server.request("DELETE", `/api/recordings/${deleted}`, user.token)).status).toBe(204)
  expect(localKeys(server)).toEqual([user.id, `${user.id}/${kept}`])
  await server.stop()
  rmSync(join(inTheWay, user.id, `${deleted}.key`), { recursive: true })
  writeFileSync(join(inTheWay, user.id, `${deleted}.key`), "the copy")
  await server.start()
  await until(() => copies(server).length === 2)
  expect(copies(server)).toEqual(localKeys(server))
})

test("should leave no copy of a key that was destroyed while its copy was being written", async () => {
  const copies = new Set<string>()
  const written = Promise.withResolvers<void>()
  let failures = 1
  const storage: Blobs = {
    put: async (name) => {
      if (name === "keys/usr_c.key" && failures-- > 0) throw new Error("storage is down")
      await written.promise
      copies.add(name)
    },
    delete: async (name) => void copies.delete(name),
    get: () => Promise.reject(new Error("not needed")),
    list: async () => [],
  }
  const dir = mkdtempSync(join(tmpdir(), "sooth-keys-"))
  const keys = await Keys.open(openLocalDatabase(dir), storage, 60, () => {})
  keys.create("usr_a")
  keys.create("usr_b")
  keys.create("usr_c")
  await Bun.sleep(5)
  keys.destroy("usr_a")
  await Bun.sleep(30)
  written.resolve()
  await until(() => copies.has("keys/usr_c.key"))
  await keys.close()
  expect([...copies].sort()).toEqual(["keys/usr_b.key", "keys/usr_c.key"])
  rmSync(dir, { recursive: true })
})

test("should not start when the keys of its accounts can't be found", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  await until(() => copies(server).length === 1)
  const backup = backUp(server)
  const copy = join(server.blobDir, "keys", `${user.id}.key`)
  const key = readFileSync(copy)
  rmSync(copy)
  await expect(restore(server, backup)).rejects.toThrow("None of the accounts")

  // Nothing was lost by trying.
  writeFileSync(copy, key)
  rmSync(join(server.dir, "local.db"))
  await server.start()
  expect((await server.request("GET", "/api/me", user.token)).status).toBe(200)
})

test("should lock what a database from before has in the open, and lose none of it", async () => {
  const server = new TestServer()
  await server.stop()
  rmSync(join(server.dir, "sooth.db"))
  const makeOld = () => {
    const db = new Database(join(server.dir, "sooth.db"))
    db.run("PRAGMA journal_mode = WAL")
    db.run(readFileSync(join(import.meta.dir, "before-keys.sql"), "utf8"))
    db.close()
  }
  const check = async () => {
    const ann = `sooth_session=${signSession("usr_ann", SECRETS.SESSION_SECRET)}`
    expect(await read<Me>(server, "/api/me", ann)).toMatchObject({
      email: "ann@example.com",
      publicKey: "AQE=",
      free: null,
    })
    expect(
      (await read<Me>(server, "/api/me", `sooth_session=${signSession("usr_bo", SECRETS.SESSION_SECRET)}`)).email,
    ).toBe("bo@example.com")
    const device = {
      id: "dev_phone",
      name: "Ann's phone",
      kind: "android",
      createdAt: 3,
      lastUsedAt: 4,
      current: false,
    }
    expect(await read<object[]>(server, "/api/devices", ann)).toEqual([device])
    const lockedKey = Buffer.from("lockedkey").toString("base64")
    const passkey = { id: "passkey", name: "Ann's laptop", lockedKey, createdAt: 6 }
    expect(await read<object[]>(server, "/api/passkeys", ann)).toEqual([passkey])
    expect(await read<object>(server, "/api/pieces", ann)).toEqual({
      number: 4,
      pieces: [
        { id: "piece_gone", version: 2, content: null },
        { id: "piece_words", version: 1, content: Buffer.from("content").toString("base64") },
      ],
    })
    const models = { transcriptionModel: "deepgram/nova-3", cleanupModel: "openai/gpt-6-luna" }
    const second = { id: "take_second", createdAt: 2000, durationMs: 20, ...models, cleanupLevel: "light" }
    const first = { id: "take_first", createdAt: 1000, durationMs: 10, ...models, cleanupLevel: "medium" }
    const page = await read<RecordingPage>(server, "/api/recordings?limit=1", ann)
    expect(page as object).toEqual({
      recordings: [{ ...second, audioBytes: 200, payload: "AgI=", number: 1, place: 2 }],
      next: "2",
    })
    expect(await read<object>(server, `/api/recordings?limit=1&before=${page.next}`, ann)).toEqual({
      recordings: [{ ...first, audioBytes: 100, payload: "AQ==", number: 4, place: 1 }],
      next: null,
    })
    const db = new Database(join(server.dir, "sooth.db"))
    expect(db.query("SELECT token FROM invites").all()).toEqual([{ token: "inv_open" }])
    expect(db.query("SELECT id, number FROM deleted_recordings").all()).toEqual([{ id: "take_gone", number: 2 }])
    expect(db.query("SELECT user_id FROM usage").all()).toEqual([{ user_id: "usr_ann" }])
    expect(db.query("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }])
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([])
    db.close()
  }
  makeOld()
  await server.start()
  await check()
  // The invite that was still open lets its address in.
  expect((await server.googleLogin("cy@example.com")).status).toBe(302)

  // It stopped before the database was written, but after the keys were made.
  await server.stop()
  for (const file of ["sooth.db", "sooth.db-wal", "sooth.db-shm"]) rmSync(join(server.dir, file), { force: true })
  makeOld()
  await server.start()
  await check()
  await server.stop()
  const db = new Database(join(server.dir, "sooth.db"))
  db.run("PRAGMA wal_checkpoint(TRUNCATE)")
  db.close()
  const bytes = readFileSync(join(server.dir, "sooth.db"))
  for (const text of ["@example.com", "Ann's", "content\0", "lockedkey", "light"])
    expect(bytes.includes(text)).toBe(false)
})

test("should forget the words and instructions that it once kept with each recording", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const id = await dictate(server, user)
  const before = await read<object>(server, `/api/recordings/${id}`, user.token)
  await server.stop()
  const local = openLocalDatabase(server.dir)
  // They are here already, so it neither reads nor writes a copy.
  const keys = await Keys.open(local, {} as Blobs, 1_000, () => {})
  const keyId = `${user.id}/${id}`
  const db = new Database(join(server.dir, "sooth.db"))
  const content = () => {
    const [row] = db.query<{ content: Uint8Array }, []>("SELECT content FROM recordings").all()
    return JSON.parse(keys.unlock(keyId, row!.content).toString()) as object
  }
  const kept = content()
  const settings = { words: ["Threa"], mishearings: [], onlyMyVoice: false, cleanupInstructions: "Write in Swedish" }
  db.query("UPDATE recordings SET content = ?").run(
    keys.lock(keyId, Buffer.from(JSON.stringify({ ...kept, ...settings }))),
  )
  db.run("PRAGMA user_version = 6")

  await server.start()
  expect(content()).toEqual(kept)
  expect(await read<object>(server, `/api/recordings/${id}`, user.token)).toEqual(before)
  db.close()
  await keys.close()
  local.close()
})
