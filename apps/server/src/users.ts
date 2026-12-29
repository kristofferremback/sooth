import type { Database } from "bun:sqlite"
import { newId } from "./ids"

export interface User {
  id: string
  email: string
  publicKey: Uint8Array | null
  /** Invited, or an owner. Anyone else has a free allowance. */
  unlimited: boolean
}

interface UserRow {
  id: string
  email: string
  public_key: Uint8Array | null
  unlimited: number
}

export function findUser(db: Database, id: string): User | null {
  const row = db.query<UserRow, [string]>("SELECT id, email, public_key, unlimited FROM users WHERE id = ?").get(id)
  return row && { id: row.id, email: row.email, publicKey: row.public_key, unlimited: row.unlimited === 1 }
}

/** Someone who is unlimited already stays that. */
export function ensureUser(db: Database, email: string, unlimited: boolean): string {
  db.query(
    `INSERT INTO users (id, email, created_at, unlimited) VALUES (?, ?, ?, ?)
     ON CONFLICT (email) DO UPDATE SET unlimited = max(unlimited, excluded.unlimited)`,
  ).run(newId("usr"), email, Date.now(), Number(unlimited))
  return db.query<{ id: string }, [string]>("SELECT id FROM users WHERE email = ?").get(email)!.id
}

/** False when the user already has a key: recordings are sealed to it, so it can't be replaced. */
export function setPublicKey(db: Database, userId: string, publicKey: Uint8Array): boolean {
  return (
    db.query("UPDATE users SET public_key = ? WHERE id = ? AND public_key IS NULL").run(publicKey, userId).changes > 0
  )
}

/** With everything that is theirs, except the sealed audio: that is left for `Recordings.sweep`. */
export function deleteUser(db: Database, { id, email }: User): void {
  db.transaction(() => {
    db.query("INSERT OR IGNORE INTO abandoned_blobs (key) SELECT audio_key FROM recordings WHERE user_id = ?").run(id)
    db.query("DELETE FROM invites WHERE email = ?").run(email)
    db.query("DELETE FROM users WHERE id = ?").run(id)
  })()
}
