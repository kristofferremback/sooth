import { Database } from "bun:sqlite"
import { mkdirSync } from "node:fs"
import { join } from "node:path"

export const DATABASE_FILE = "sooth.db"

/** Applied in order; `user_version` is how many have run. Never edit one that has shipped. */
const MIGRATIONS = [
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
]

export function openDatabase(dataDir: string): Database {
  mkdirSync(dataDir, { recursive: true })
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
      db.run(MIGRATIONS[i]!)
      db.run(`PRAGMA user_version = ${i + 1}`)
    })()
  }
  return db
}
