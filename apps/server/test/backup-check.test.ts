import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { TestServer } from "./harness"

let server: TestServer

/** Copies the database as it is, like a backup that keeps up. */
const copy = async (to: string) => {
  const db = new Database(join(server.dir, "sooth.db"))
  db.query("VACUUM INTO ?").run(to)
  db.close()
}

function start(restoreBackup: (to: string) => Promise<void>): void {
  server = new TestServer({ restoreBackup, timing: { backupLookMs: 20, backupCopyMs: 1 } })
}

const status = async () => (await server.request("GET", "/healthz/backup", "")).status
const problem = () => server.logs.findLast(({ event }) => event === "backup_check_failed")?.fields?.code

async function until(check: () => unknown): Promise<void> {
  for (const deadline = Date.now() + 4_000; !(await check()); await Bun.sleep(10)) {
    if (Date.now() > deadline) throw new Error("Timed out")
  }
}

test("should say that the backup works once it has been restored, also after a restart", async () => {
  let restored = 0
  start(async (to) => {
    restored++
    await copy(to)
  })
  await server.createUser()
  await until(async () => (await status()) === 200)
  await server.restart()
  expect(await status()).toBe(200)
  await Bun.sleep(100)
  expect(restored).toBe(1)
})

test("should not call a backup working that is old, broken or without its keys", async () => {
  let restore = async (to: string) => {
    await copy(to)
    const db = new Database(to)
    db.run("UPDATE backup_check SET marked_at = marked_at - 1")
    db.close()
  }
  start((to) => restore(to))
  await server.createUser()
  await until(() => problem() === "old")
  restore = async (to) => writeFileSync(to, "no database")
  await until(() => problem() === "SQLITE_NOTADB")
  restore = async () => Promise.reject(Object.assign(new Error(), { code: "restore_failed" }))
  await until(() => problem() === "restore_failed")
  const { TMPDIR } = process.env
  process.env.TMPDIR = "/nowhere"
  await until(() => problem() === "ENOENT")
  if (TMPDIR === undefined) delete process.env.TMPDIR
  else process.env.TMPDIR = TMPDIR

  const keys = join(server.dir, "blobs", "keys")
  const [name] = readdirSync(keys)
  writeFileSync(join(keys, name!), "another key")
  restore = copy
  await until(() => problem() === "key_differs")
  rmSync(join(keys, name!))
  await until(() => problem() === "key_missing")
  expect(await status()).toBe(503)
})
