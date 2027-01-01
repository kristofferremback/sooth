import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Blobs } from "@sooth/server/blobs"
import { atOneMoment, connect, type Db, type Sql } from "@sooth/server/db"
import { unlock, unlockText } from "@sooth/server/keys"
import type { Log } from "@sooth/server/log"

const FOLDER = "backups/"
const STATE = `${FOLDER}state.json`
/** One copy of every key, for all the dumps. Who is missing in it can't be read in any of them. */
const KEYS = `${FOLDER}keys.json`
const DUMP = ".dump"
const DAY = 24 * 60 * 60_000
/** After there is a newer one. */
const KEPT_MS = 2 * DAY

/** What nobody misses, and nothing but the server needs to have. */
const LEFT_OUT = ["device_requests", "email_codes"]
/** More changes than an account gets between two backups. */
const SKIPPED_NUMBERS = 10_000

/** What has a key, and the id of it. */
const LOCKED = [
  { table: "users", key: "id" },
  { table: "recordings", key: "user_id || '/' || id" },
  { table: "invites", key: "created_by || '/' || token" },
  { table: "waitlist", key: "id" },
]
const LOCKED_IDS = LOCKED.map(({ table, key }) => `SELECT ${key} FROM ${table}`).join(" UNION ALL ")
/** How many recordings are read at a time. */
const ROWS = 100

interface State {
  /** The only one that may replace what is there. */
  database: string
  changes: string
  /** Whether there were any accounts. They don't all go at once. */
  used: boolean
  /** The newest dump that was restored to see that it can be, and when. */
  tested: string | null
  testedAt: number
}
type Key = [id: string, userId: string | null, key: string]

class BackupError extends Error {
  constructor(readonly code: string) {
    super(code)
  }
}

/** Makes a backup if something changed since the last one, and restores one a day into a database of its own. */
export async function backUp(databaseUrl: string, blobs: Blobs, log: Log, now = Date.now()): Promise<void> {
  const startedAt = performance.now()
  const files = await blobs.list(FOLDER)
  const last = files.includes(STATE) ? await readJson<State>(blobs, STATE) : null
  const sql = connect(databaseUrl)
  try {
    const { database, changes } = await identify(sql)
    if (last && last.database !== database) throw new BackupError("another_database")
    const state = last ?? newState(database)
    const dumps = files.filter((file) => file.endsWith(DUMP)).sort()
    const isNew = state.changes !== changes || !dumps.length
    if (isNew) {
      const { keys, dump } = await read(sql, databaseUrl)
      const used = keys.some(([, userId]) => userId)
      if (state.used && !used) throw new BackupError("no_accounts")
      // In this order: a dump without its keys is worth nothing.
      await writeJson(blobs, KEYS, keys)
      dumps.push(`${FOLDER}${now}${DUMP}`)
      await blobs.put(dumps.at(-1)!, dump)
      await writeJson(blobs, STATE, Object.assign(state, { changes, used }))
      log("backed_up", { bytes: dump.length, keys: keys.length, ms: Math.round(performance.now() - startedAt) })
    }
    const newest = dumps.at(-1)!
    if (state.tested !== newest && now - state.testedAt > DAY) {
      const rows = await testRestoring(sql, databaseUrl, blobs, newest)
      await writeJson(blobs, STATE, Object.assign(state, { tested: newest, testedAt: now }))
      log("restoring_works", { rows, ms: Math.round(performance.now() - startedAt) })
    } else if (!isNew) log("nothing_new", { ms: Math.round(performance.now() - startedAt) })
    // Last, so that they all stay while the newest can't be restored.
    for (const [i, next] of dumps.slice(1).entries()) if (now - madeAt(next) > KEPT_MS) await blobs.delete(dumps[i]!)
  } finally {
    await sql.end()
  }
}

/** Fills an empty database with the newest backup. From then on, it is the one that gets backed up. */
export async function restore(databaseUrl: string, blobs: Blobs, log: Log): Promise<void> {
  const newest = (await blobs.list(FOLDER))
    .filter((file) => file.endsWith(DUMP))
    .sort()
    .at(-1)
  if (!newest) throw new BackupError("no_backup")
  const sql = connect(databaseUrl)
  try {
    const { count } = await sql`SELECT 1 FROM pg_tables WHERE schemaname = 'public'`
    if (count) throw new BackupError("not_empty")
    await loadDump(databaseUrl, blobs, newest)
    await addKeys(sql, blobs)
    await accept(sql, blobs)
    log("restored", { from: new Date(madeAt(newest)).toISOString() })
  } finally {
    await sql.end()
  }
}

/** Backs up this database from now on, whichever it was before. */
export async function accept(sql: Sql, blobs: Blobs): Promise<void> {
  const { database } = await identify(sql)
  await writeJson(blobs, STATE, newState(database))
}

const newState = (database: string): State => ({ database, changes: "", used: false, tested: null, testedAt: 0 })

/**
 * Postgres counts every row that is added, changed or deleted, so this costs next to nothing when nothing was. The
 * count can be some seconds late, which only makes the next backup one too many. It starts again after a crash.
 */
async function identify(sql: Sql): Promise<Pick<State, "database" | "changes">> {
  const [row] = await sql<Pick<State, "database" | "changes">[]>`
    SELECT
      (SELECT system_identifier FROM pg_control_system()) || '/' ||
        (SELECT oid FROM pg_database WHERE datname = current_database()) AS database,
      (SELECT stats_reset FROM pg_stat_bgwriter) || '/' || (
        SELECT coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0) FROM pg_stat_user_tables
        WHERE relname != ALL(${LEFT_OUT})
      ) AS changes`
  return row!
}

/** Both as they are at the same moment. */
function read(sql: Sql, databaseUrl: string): Promise<{ keys: Key[]; dump: Uint8Array }> {
  return atOneMoment(sql, async (tx) => {
    for (const { table, key } of LOCKED) {
      const { count } = await tx.unsafe(`SELECT 1 FROM ${table} WHERE ${key} NOT IN (SELECT id FROM keys) LIMIT 1`)
      if (count) throw new BackupError("keys_missing")
    }
    const rows = await tx<{ id: string; user_id: string | null; key: Uint8Array }[]>`
      SELECT id, user_id, key FROM keys ORDER BY id`
    const [moment] = await tx<{ id: string }[]>`SELECT pg_export_snapshot() AS id`
    const without = ["keys", ...LEFT_OUT].map((table) => `--exclude-table-data=${table}`)
    // Not by way of its output: Bun 1.3.14 takes ten times the room for that.
    const dir = await mkdtemp(join(tmpdir(), "sooth-backup-"))
    try {
      const file = join(dir, "dump")
      const options = ["--format=custom", `--file=${file}`, `--snapshot=${moment!.id}`, ...without]
      await run(["pg_dump", ...options], databaseUrl)
      return {
        keys: rows.map(({ id, user_id, key }): Key => [id, user_id, toBase64(key)]),
        dump: await Bun.file(file).bytes(),
      }
    } finally {
      await rm(dir, { recursive: true })
    }
  })
}

async function loadDump(databaseUrl: string, blobs: Blobs, dump: string): Promise<void> {
  const options = ["--no-owner", "--no-privileges", "--single-transaction", `--dbname=${nameOf(databaseUrl)}`]
  await run(["pg_restore", ...options], databaseUrl, await blobs.get(dump))
}

/**
 * What was deleted after the dump was made has no key, and stays deleted. Gives how many keys are for something that
 * isn't in the dump, as there can be when the next one didn't get there.
 */
async function addKeys(sql: Sql, blobs: Blobs): Promise<number> {
  const keys = await readJson<Key[]>(blobs, KEYS)
  return sql.begin(async (tx) => {
    await tx`
      INSERT INTO keys (id, user_id, key)
      SELECT id, user_id, decode(key, 'base64')
      FROM unnest(${keys.map(([id]) => id)}::text[], ${keys.map(([, userId]) => userId)}::text[],
        ${keys.map(([, , key]) => key)}::text[]) AS saved (id, user_id, key)
      WHERE user_id IS NULL OR user_id IN (SELECT id FROM users)`
    await tx`
      INSERT INTO abandoned_blobs (key)
      SELECT audio_key FROM recordings WHERE user_id || '/' || id NOT IN (SELECT id FROM keys) ON CONFLICT DO NOTHING`
    for (const { table, key } of LOCKED) {
      await tx.unsafe(`DELETE FROM ${table} WHERE ${key} NOT IN (SELECT id FROM keys)`)
    }
    // A device may have had changes that are lost now. It only asks for those after the last one it has.
    await tx`UPDATE users SET last_number = last_number + ${SKIPPED_NUMBERS}`
    await tx.unsafe(`DELETE FROM keys WHERE id NOT IN (${LOCKED_IDS})`)
    const [added] = await tx<{ n: number }[]>`SELECT count(*) AS n FROM keys`
    return keys.length - added!.n
  })
}

/** A backup that nobody restores fails unnoticed. Gives how many rows could be read again. */
async function testRestoring(sql: Sql, databaseUrl: string, blobs: Blobs, dump: string): Promise<number> {
  const name = `${nameOf(databaseUrl)}_test_of_backup`
  const url = new URL(databaseUrl)
  url.pathname = name
  // One that was cut short may have left it.
  await sql`DROP DATABASE IF EXISTS ${sql(name)} WITH (FORCE)`
  await sql`CREATE DATABASE ${sql(name)} TEMPLATE template0`
  const restored = connect(url.href)
  try {
    await loadDump(url.href, blobs, dump)
    // These keep out of the log that Postgres writes of every change, where a destroyed one would stay longer.
    await restored`ALTER TABLE keys SET UNLOGGED`
    if (await addKeys(restored, blobs)) throw new BackupError("incomplete")
    return await readEverything(restored)
  } finally {
    await restored.end()
    await sql`DROP DATABASE ${sql(name)} WITH (FORCE)`
  }
}

/** Throws when something can't be unlocked with the key it has. */
async function readEverything(db: Db): Promise<number> {
  const emails = await db<{ key: Uint8Array; email: string }[]>`
    SELECT key, email FROM users JOIN keys USING (id)
    UNION ALL SELECT key, email FROM waitlist JOIN keys USING (id)
    UNION ALL SELECT key, email FROM invites JOIN keys ON keys.id = created_by || '/' || token`
  for (const { key, email } of emails) unlockText(key, email)
  let rows = emails.length
  const recordings = db<{ key: Uint8Array; content: Uint8Array }[]>`
    SELECT key, content FROM recordings JOIN keys ON keys.id = recordings.user_id || '/' || recordings.id`
  for await (const some of recordings.cursor(ROWS)) {
    for (const { key, content } of some) unlock(key, content)
    rows += some.length
  }
  return rows
}

async function run(command: string[], databaseUrl: string, input?: Uint8Array<ArrayBuffer>): Promise<void> {
  const { hostname, port, username, password } = new URL(databaseUrl)
  const { PATH } = process.env
  const child = Bun.spawn(command, {
    // Not as arguments, which anyone on the machine can see.
    env: {
      PATH,
      PGHOST: hostname,
      PGPORT: port || "5432",
      PGUSER: decodeURIComponent(username),
      PGPASSWORD: decodeURIComponent(password),
      PGDATABASE: nameOf(databaseUrl),
    },
    stdin: input ?? "ignore",
    stdout: "ignore",
    stderr: "inherit",
  })
  if ((await child.exited) !== 0) throw new BackupError(`${command[0]}_failed`)
}

const toBase64 = (key: Uint8Array) => Buffer.from(key).toString("base64")
const nameOf = (databaseUrl: string) => decodeURIComponent(new URL(databaseUrl).pathname.slice(1))
const madeAt = (dump: string) => Number(dump.slice(FOLDER.length, -DUMP.length))

const readJson = async <T>(blobs: Blobs, name: string) => JSON.parse(Buffer.from(await blobs.get(name)).toString()) as T
const writeJson = (blobs: Blobs, name: string, value: unknown) => blobs.put(name, Buffer.from(JSON.stringify(value)))
