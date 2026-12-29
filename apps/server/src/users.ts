import type { Database } from "bun:sqlite"
import { newId } from "./ids"

export interface User {
  id: string
  email: string
  publicKey: Uint8Array | null
}

interface UserRow {
  id: string
  email: string
  public_key: Uint8Array | null
}

export function findUser(db: Database, id: string): User | null {
  const row = db.query<UserRow, [string]>("SELECT id, email, public_key FROM users WHERE id = ?").get(id)
  return row && { id: row.id, email: row.email, publicKey: row.public_key }
}

export function ensureUser(db: Database, email: string): string {
  db.query("INSERT INTO users (id, email, created_at) VALUES (?, ?, ?) ON CONFLICT (email) DO NOTHING").run(
    newId("usr"),
    email,
    Date.now(),
  )
  return db.query<{ id: string }, [string]>("SELECT id FROM users WHERE email = ?").get(email)!.id
}

/** False when the user already has a key: recordings are sealed to it, so it can't be replaced. */
export function setPublicKey(db: Database, userId: string, publicKey: Uint8Array): boolean {
  return (
    db.query("UPDATE users SET public_key = ? WHERE id = ? AND public_key IS NULL").run(publicKey, userId).changes > 0
  )
}
