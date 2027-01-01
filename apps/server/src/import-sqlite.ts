import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { connect, migrate, takeTurns } from "./db"

/** How the last version that kept everything in a file left it. */
const LAST_VERSION = 9
const ROWS = 1_000
const TABLES = {
  users: "id, email, public_key, created_at, last_number, unlimited",
  devices: "id, user_id, name, kind, token_hash, created_at, last_used_at",
  invites: "token, email, created_by, created_at, expires_at",
  waitlist: "id, email, created_at",
  recordings: "user_id, id, place, number, audio_key, content",
  deleted_recordings: "user_id, id, number",
  pieces: "user_id, id, number, version, content",
  passkeys: "id, user_id, name, locked_key, created_at",
  usage: "id, user_id, free, take_id, created_at, kind, model, audio_ms, input_tokens, output_tokens, cost_usd",
  abandoned_blobs: "key",
}
type Row = Record<string, string | number | boolean | Uint8Array | null>

/** Brings what the server kept in `dir` into an empty Postgres. Goes away once that has happened. */
export async function importSqlite(databaseUrl: string, dir: string): Promise<Record<string, number> | null> {
  if (!existsSync(join(dir, "sooth.db"))) throw new Error("There is no old database in DATA_DIR")
  const sql = connect(databaseUrl)
  await migrate(sql)
  const old = new Database(join(dir, "sooth.db"), { strict: true })
  const local = new Database(join(dir, "local.db"), { strict: true })
  try {
    return await sql.begin(async (tx) => {
      await takeTurns(tx, "migrating")
      const { count } = await tx`SELECT 1 FROM users UNION ALL SELECT 1 FROM usage LIMIT 1`
      if (count) return null
      const { user_version: version } = old.query<{ user_version: number }, []>("PRAGMA user_version").get()!
      if (version !== LAST_VERSION) throw new Error(`The old database is at version ${version}`)
      const copied: Record<string, number> = {}
      const insert = async (table: string, rows: Row[]) => {
        for (let at = 0; at < rows.length; at += ROWS) {
          await tx`INSERT INTO ${tx(table)} ${tx(rows.slice(at, at + ROWS))}`
        }
        copied[table] = rows.length
      }
      for (const [table, columns] of Object.entries(TABLES)) {
        const rows = old.query<Row, []>(`SELECT ${columns} FROM ${table}`).all()
        for (const row of rows) for (const flag of ["unlimited", "free"]) if (flag in row) row[flag] = row[flag] === 1
        await insert(table, rows)
      }
      await tx`SELECT setval(pg_get_serial_sequence('usage', 'id'), greatest((SELECT max(id) FROM usage), 1))`
      const keys = local.query<{ id: string; key: Uint8Array }, []>("SELECT id, key FROM keys").all()
      const users = new Set(
        old
          .query<{ id: string }, []>("SELECT id FROM users")
          .all()
          .map(({ id }) => id),
      )
      const owned = keys.map(({ id, key }) => ({ id, user_id: id.startsWith("usr_") ? id.split("/")[0]! : null, key }))
      await insert(
        "keys",
        owned.filter(({ user_id }) => !user_id || users.has(user_id)),
      )
      const [without] = await tx<{ n: number }[]>`
        SELECT count(*) AS n FROM (
          SELECT id FROM users UNION ALL SELECT id FROM waitlist
          UNION ALL SELECT user_id || '/' || id FROM recordings
          UNION ALL SELECT created_by || '/' || token FROM invites
        ) AS locked WHERE id NOT IN (SELECT id FROM keys)`
      if (without!.n) throw new Error(`${without!.n} rows have no key`)
      return copied
    })
  } finally {
    old.close()
    local.close()
    await sql.end()
  }
}
