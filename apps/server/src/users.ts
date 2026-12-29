import type { Store } from "./db"
import { newId } from "./ids"
import { dropInvites } from "./invites"

export interface User {
  id: string
  email: string
  publicKey: Uint8Array | null
  /** Invited, or an owner. Anyone else has a free allowance. */
  unlimited: boolean
}

export function findUser({ db, keys }: Store, id: string): User | null {
  const row = db
    .query<{ email: string; public_key: Uint8Array | null; unlimited: number }, [string]>(
      "SELECT email, public_key, unlimited FROM users WHERE id = ?",
    )
    .get(id)
  return (
    row && {
      id,
      email: keys.unlockText(id, row.email),
      publicKey: row.public_key,
      unlimited: row.unlimited === 1,
    }
  )
}

/** Unlocks every address, so that nothing in the backups tells whose account an address is. Only signing in needs it. */
export function findUserId({ db, keys }: Store, email: string): string | null {
  const users = db.query<{ id: string; email: string }, []>("SELECT id, email FROM users").all()
  return users.find((user) => keys.unlockText(user.id, user.email) === email)?.id ?? null
}

/** Someone who is unlimited already stays that. */
export function ensureUser(store: Store, email: string, unlimited: boolean): string {
  const { db, keys } = store
  const known = findUserId(store, email)
  if (known) {
    if (unlimited) db.query("UPDATE users SET unlimited = 1 WHERE id = ?").run(known)
    return known
  }
  const id = newId("usr")
  keys.create(id)
  db.query("INSERT INTO users (id, email, created_at, unlimited) VALUES (?, ?, ?, ?)").run(
    id,
    keys.lockText(id, email),
    Date.now(),
    Number(unlimited),
  )
  return id
}

/** False when the user already has a key: recordings are sealed to it, so it can't be replaced. */
export function setPublicKey({ db }: Store, userId: string, publicKey: Uint8Array): boolean {
  return (
    db.query("UPDATE users SET public_key = ? WHERE id = ? AND public_key IS NULL").run(publicKey, userId).changes > 0
  )
}

/** With everything that is theirs, except the sealed audio: that is left for `Recordings.sweep`. */
export function deleteUser(store: Store, { id, email }: User): void {
  const { db, local, keys } = store
  local.query("DELETE FROM device_requests WHERE user_id = ?").run(id)
  db.transaction(() => {
    db.query("INSERT OR IGNORE INTO abandoned_blobs (key) SELECT audio_key FROM recordings WHERE user_id = ?").run(id)
    dropInvites(store, email)
    db.query("DELETE FROM users WHERE id = ?").run(id)
    keys.destroy(id)
  })()
}
