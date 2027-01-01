import { Database } from "bun:sqlite"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { toBase64 } from "@sooth/crypto"
import type { Keys } from "./keys"

export interface Store {
  /** Backed up, so what is personal in it is locked with `keys`. */
  db: Database
  /** Never leaves this machine, and may be gone when the server starts. */
  local: Database
  keys: Keys
}

export const DATABASE_FILE = "sooth.db"
const LOCAL_FILE = "local.db"

/** Applied in order; `user_version` is how many have run. Never edit one that has shipped. */
const MIGRATIONS: (string | ((db: Database, keys: Keys) => void))[] = [
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    public_key BLOB,
    settings TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE devices (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    revoked_at INTEGER
  ) STRICT;
  CREATE INDEX devices_by_user ON devices(user_id);
  CREATE TABLE device_requests (
    device_code_hash TEXT PRIMARY KEY,
    user_code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied')),
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE invites (
    token TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    accepted_at INTEGER
  ) STRICT;
  CREATE INDEX invites_by_email ON invites(email);
  CREATE TABLE recordings (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    transcription_model TEXT NOT NULL,
    cleanup_model TEXT NOT NULL,
    cleanup_level TEXT NOT NULL,
    audio_key TEXT NOT NULL,
    audio_bytes INTEGER NOT NULL,
    payload BLOB NOT NULL,
    PRIMARY KEY (user_id, id)
  ) STRICT;
  CREATE INDEX recordings_by_time ON recordings(user_id, created_at DESC, id DESC);
  `,
  `
  CREATE TABLE usage (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    take_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    model TEXT NOT NULL,
    audio_ms INTEGER NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cost_usd REAL NOT NULL
  ) STRICT;
  CREATE INDEX usage_by_time ON usage(created_at);
  `,
  // Settings that the server could read are gone. The devices keep them in pieces, which it can't.
  `
  ALTER TABLE users DROP COLUMN settings;
  ALTER TABLE users ADD COLUMN last_number INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE recordings ADD COLUMN number INTEGER NOT NULL DEFAULT 0;
  UPDATE recordings SET number = place FROM (
    SELECT rowid AS row, row_number() OVER (PARTITION BY user_id ORDER BY created_at, id) AS place FROM recordings
  ) WHERE recordings.rowid = row;
  UPDATE users SET last_number = (SELECT count(*) FROM recordings WHERE user_id = users.id);
  CREATE UNIQUE INDEX recordings_by_number ON recordings(user_id, number);
  CREATE TABLE deleted_recordings (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    number INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  ) STRICT;
  CREATE UNIQUE INDEX deleted_recordings_by_number ON deleted_recordings(user_id, number);
  CREATE TABLE pieces (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    number INTEGER NOT NULL,
    version INTEGER NOT NULL,
    content BLOB,
    PRIMARY KEY (user_id, id)
  ) STRICT;
  CREATE UNIQUE INDEX pieces_by_number ON pieces(user_id, number);
  `,
  `
  ALTER TABLE device_requests ADD COLUMN sealed_key BLOB;
  CREATE TABLE passkeys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    locked_key BLOB NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX passkeys_by_user ON passkeys(user_id);
  `,
  // Everyone so far was invited. What someone used stays when they delete their account, without them.
  `
  ALTER TABLE users ADD COLUMN unlimited INTEGER NOT NULL DEFAULT 0;
  UPDATE users SET unlimited = 1;
  CREATE TABLE anonymous_usage (
    id INTEGER PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    free INTEGER NOT NULL,
    take_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    model TEXT NOT NULL,
    audio_ms INTEGER NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cost_usd REAL NOT NULL
  ) STRICT;
  INSERT INTO anonymous_usage
    SELECT id, user_id, 0, take_id, created_at, kind, model, audio_ms, input_tokens, output_tokens, cost_usd FROM usage;
  DROP TABLE usage;
  ALTER TABLE anonymous_usage RENAME TO usage;
  CREATE INDEX usage_by_time ON usage(created_at);
  CREATE INDEX usage_by_user ON usage(user_id, created_at);
  CREATE TABLE abandoned_blobs (key TEXT PRIMARY KEY) STRICT;
  `,
  lockEverything,
  forgetSettings,
  `
  CREATE TABLE IF NOT EXISTS backup_check (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    -- Written just before a backup is tried, to find it in there.
    marked_at INTEGER NOT NULL,
    worked_at INTEGER
  ) STRICT;
  `,
  `
  CREATE TABLE IF NOT EXISTS waitlist (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
  `,
]

/** Recordings were saved with all the settings of their account, where only the models belong. */
function forgetSettings(db: Database, keys: Keys): void {
  type Row = { user_id: string; id: string; content: Uint8Array }
  for (const { user_id, id, content } of db.query<Row, []>("SELECT user_id, id, content FROM recordings").all()) {
    const keyId = `${user_id}/${id}`
    // It was deleted after the backup that this database came from.
    if (!keys.has(keyId)) continue
    const { createdAt, durationMs, transcriptionModel, cleanupModel, cleanupLevel, audioBytes, payload } = JSON.parse(
      keys.unlock(keyId, content).toString(),
    )
    const kept = { createdAt, durationMs, transcriptionModel, cleanupModel, cleanupLevel, audioBytes, payload }
    db.query("UPDATE recordings SET content = ? WHERE user_id = ? AND id = ?").run(
      keys.lock(keyId, Buffer.from(JSON.stringify(kept))),
      user_id,
      id,
    )
  }
}

/** From here on every `email`, `name`, `locked_key` and `content` are locked by the server. See keys.ts. */
function lockEverything(db: Database, keys: Keys): void {
  db.run(`
    DROP TABLE device_requests;
    DELETE FROM devices WHERE revoked_at IS NOT NULL;
    ALTER TABLE devices DROP COLUMN revoked_at;
    DELETE FROM invites WHERE accepted_at IS NOT NULL;
    ALTER TABLE invites DROP COLUMN accepted_at;
    DROP INDEX invites_by_email;
    CREATE TABLE locked_recordings (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      -- The first number it had, which gives the order they were made in.
      place INTEGER NOT NULL,
      number INTEGER NOT NULL,
      audio_key TEXT NOT NULL,
      content BLOB NOT NULL,
      PRIMARY KEY (user_id, id)
    ) STRICT;
  `)
  const rows = <Row>(table: string) => db.query<Row, []>(`SELECT * FROM ${table}`).all()
  for (const { id, email } of rows<{ id: string; email: string }>("users")) {
    keys.create(id)
    db.query("UPDATE users SET email = ? WHERE id = ?").run(keys.lockText(id, email), id)
  }
  for (const { token, created_by, email } of rows<{ token: string; created_by: string; email: string }>("invites")) {
    const keyId = `${created_by}/${token}`
    keys.create(keyId)
    db.query("UPDATE invites SET email = ? WHERE token = ?").run(keys.lockText(keyId, email), token)
  }
  for (const { id, user_id, name } of rows<{ id: string; user_id: string; name: string }>("devices")) {
    db.query("UPDATE devices SET name = ? WHERE id = ?").run(keys.lockText(user_id, name), id)
  }
  type Passkey = { id: string; user_id: string; name: string; locked_key: Uint8Array }
  for (const { id, user_id, name, locked_key } of rows<Passkey>("passkeys")) {
    db.query("UPDATE passkeys SET name = ?, locked_key = ? WHERE id = ?").run(
      keys.lockText(user_id, name),
      keys.lock(user_id, locked_key),
      id,
    )
  }
  type Piece = { user_id: string; id: string; content: Uint8Array }
  for (const { user_id, id, content } of rows<Piece>("pieces WHERE content IS NOT NULL")) {
    db.query("UPDATE pieces SET content = ? WHERE user_id = ? AND id = ?").run(keys.lock(user_id, content), user_id, id)
  }
  type Recording = {
    user_id: string
    id: string
    created_at: number
    duration_ms: number
    transcription_model: string
    cleanup_model: string
    cleanup_level: string
    audio_key: string
    audio_bytes: number
    payload: Uint8Array
    number: number
  }
  const places = new Map<string, number>()
  for (const row of rows<Recording>("recordings ORDER BY created_at, id")) {
    const keyId = `${row.user_id}/${row.id}`
    keys.create(keyId)
    const place = (places.get(row.user_id) ?? 0) + 1
    places.set(row.user_id, place)
    const content = {
      createdAt: row.created_at,
      durationMs: row.duration_ms,
      transcriptionModel: row.transcription_model,
      cleanupModel: row.cleanup_model,
      cleanupLevel: row.cleanup_level,
      audioBytes: row.audio_bytes,
      payload: toBase64(row.payload),
    }
    db.query(
      "INSERT INTO locked_recordings (user_id, id, place, number, audio_key, content) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(row.user_id, row.id, place, row.number, row.audio_key, keys.lock(keyId, Buffer.from(JSON.stringify(content))))
  }
  db.run(`
    DROP TABLE recordings;
    ALTER TABLE locked_recordings RENAME TO recordings;
    CREATE UNIQUE INDEX recordings_by_place ON recordings(user_id, place);
    CREATE UNIQUE INDEX recordings_by_number ON recordings(user_id, number);
  `)
}

/** What was deleted after the backup that this database came from, or just before the server crashed. */
function deleteWithoutKeys(db: Database, keys: Keys): void {
  db.transaction(() => {
    for (const { id } of db.query<{ id: string }, []>("SELECT id FROM users").all()) {
      if (keys.has(id)) continue
      db.query("INSERT OR IGNORE INTO abandoned_blobs (key) SELECT audio_key FROM recordings WHERE user_id = ?").run(id)
      db.query("DELETE FROM users WHERE id = ?").run(id)
    }
    for (const { user_id, id } of db
      .query<{ user_id: string; id: string }, []>("SELECT user_id, id FROM recordings")
      .all()) {
      if (!keys.has(`${user_id}/${id}`))
        db.query("DELETE FROM recordings WHERE user_id = ? AND id = ?").run(user_id, id)
    }
    for (const { created_by, token } of db
      .query<{ created_by: string; token: string }, []>("SELECT * FROM invites")
      .all()) {
      if (!keys.has(`${created_by}/${token}`)) db.query("DELETE FROM invites WHERE token = ?").run(token)
    }
    for (const { id } of db.query<{ id: string }, []>("SELECT id FROM waitlist").all()) {
      if (!keys.has(id)) db.query("DELETE FROM waitlist WHERE id = ?").run(id)
    }
  })()
}

/** What only this machine has: the keys, and requests to connect a device, which nobody misses when they are gone. */
export function openLocalDatabase(dataDir: string): Database {
  mkdirSync(dataDir, { recursive: true })
  const local = new Database(join(dataDir, LOCAL_FILE), { strict: true })
  // A log would keep destroyed keys for a while.
  local.run("PRAGMA journal_mode = DELETE")
  local.run("PRAGMA secure_delete = ON")
  local.run(`
    CREATE TABLE IF NOT EXISTS device_requests (
      device_code_hash TEXT PRIMARY KEY,
      user_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied')),
      user_id TEXT,
      expires_at INTEGER NOT NULL,
      sealed_key BLOB
    ) STRICT
  `)
  return local
}

export function openDatabase(dataDir: string, keys: Keys): Database {
  const db = new Database(join(dataDir, DATABASE_FILE), { strict: true })
  db.run("PRAGMA busy_timeout = 5000")
  db.run("PRAGMA journal_mode = WAL")
  db.run("PRAGMA synchronous = NORMAL")
  db.run("PRAGMA foreign_keys = ON")
  // Or what was deleted, such as settings from before they were sealed, stays readable in the file and its backups.
  db.run("PRAGMA secure_delete = ON")
  const { user_version: version } = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!
  if (version > MIGRATIONS.length) throw new Error(`Database is at version ${version}, newer than this server`)
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.transaction(() => {
      const migration = MIGRATIONS[i]!
      if (typeof migration === "string") db.run(migration)
      else migration(db, keys)
      db.run(`PRAGMA user_version = ${i + 1}`)
    })()
  }
  const accounts = db.query<{ id: string }, []>("SELECT id FROM users").all()
  if (accounts.length && !accounts.some(({ id }) => keys.has(id))) {
    // Going on would delete them all.
    throw new Error(
      `None of the accounts in ${DATABASE_FILE} has a key. To look for copies in the bucket again, remove ${LOCAL_FILE}. ` +
        `If every account was deleted after this backup was made, remove ${DATABASE_FILE} instead.`,
    )
  }
  deleteWithoutKeys(db, keys)
  return db
}
