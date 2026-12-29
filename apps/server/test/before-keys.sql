-- A database from before the server locked what is personal in it.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  public_key BLOB,
  created_at INTEGER NOT NULL,
  last_number INTEGER NOT NULL DEFAULT 0, unlimited INTEGER NOT NULL DEFAULT 0) STRICT;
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
  expires_at INTEGER NOT NULL,
  sealed_key BLOB) STRICT;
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
  payload BLOB NOT NULL, number INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, id)
) STRICT;
CREATE INDEX recordings_by_time ON recordings(user_id, created_at DESC, id DESC);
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
CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  locked_key BLOB NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX passkeys_by_user ON passkeys(user_id);
CREATE TABLE "usage" (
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
CREATE INDEX usage_by_time ON usage(created_at);
CREATE INDEX usage_by_user ON usage(user_id, created_at);
CREATE TABLE abandoned_blobs (key TEXT PRIMARY KEY) STRICT;

INSERT INTO users VALUES
  ('usr_ann', 'ann@example.com', x'0101', 1, 4, 1),
  ('usr_bo', 'bo@example.com', NULL, 2, 0, 0);
INSERT INTO devices VALUES
  ('dev_phone', 'usr_ann', 'Ann''s phone', 'android', 'hash1', 3, 4, NULL),
  ('dev_old', 'usr_ann', 'Ann''s old phone', 'android', 'hash2', 3, NULL, 5);
INSERT INTO device_requests VALUES ('hash3', 'ABCD-1234', 'Ann''s laptop', 'cli', 'pending', NULL, 9000000000000, NULL);
INSERT INTO invites VALUES
  ('inv_open', 'cy@example.com', 'usr_ann', 1, 9000000000000, NULL),
  ('inv_used', 'bo@example.com', 'usr_ann', 1, 9000000000000, 2);
INSERT INTO recordings VALUES
  ('usr_ann', 'take_second', 2000, 20, 'deepgram/nova-3', 'openai/gpt-6-luna', 'light', 'usr_ann/take_second.opus.sealed', 200, x'0202', 1),
  ('usr_ann', 'take_first', 1000, 10, 'deepgram/nova-3', 'openai/gpt-6-luna', 'medium', 'usr_ann/take_first.opus.sealed', 100, x'01', 4);
INSERT INTO deleted_recordings VALUES ('usr_ann', 'take_gone', 2);
INSERT INTO pieces VALUES ('usr_ann', 'piece_words', 3, 1, x'636F6E74656E74'), ('usr_ann', 'piece_gone', 2, 2, NULL);
INSERT INTO passkeys VALUES ('passkey', 'usr_ann', 'Ann''s laptop', x'6C6F636B65646B6579', 6);
INSERT INTO usage VALUES (1, 'usr_ann', 0, 'take_first', 1000, 'speech', 'deepgram/nova-3', 10, 0, 0, 0.1);
PRAGMA user_version = 5;
