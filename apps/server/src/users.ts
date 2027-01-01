import { takeTurns, type Db, type Sql } from "./db"
import { newId } from "./ids"
import { dropInvites } from "./invites"
import { createKey, lockText, unlockText } from "./keys"
import { notify } from "./notices"

export interface User {
  id: string
  email: string
  publicKey: Uint8Array | null
  /** Invited, or an owner. Anyone else has a free allowance. */
  unlimited: boolean
  /** Locks what is theirs, apart from recordings and invites. */
  key: Uint8Array
}

export async function findUser(db: Db, id: string): Promise<User | null> {
  const [row] = await db<User[]>`
    SELECT users.id, email, public_key AS "publicKey", unlimited, key FROM users JOIN keys USING (id)
    WHERE users.id = ${id}`
  return row ? { ...row, email: unlockText(row.key, row.email) } : null
}

/** Unlocks every address, so that nothing in the backups tells whose account an address is. Only signing in needs it. */
export async function findUserId(db: Db, email: string): Promise<string | null> {
  const users = await db<{ id: string; email: string; key: Uint8Array }[]>`
    SELECT id, email, key FROM users JOIN keys USING (id)`
  return users.find((user) => unlockText(user.key, user.email) === email)?.id ?? null
}

/** Someone who is unlimited already stays that. Takes its turn with the addresses in `tx`. */
export async function ensureUser(tx: Db, email: string, unlimited: boolean): Promise<string> {
  await takeTurns(tx, "addresses")
  const known = await findUserId(tx, email)
  if (known) {
    if (unlimited) await tx`UPDATE users SET unlimited = true WHERE id = ${known}`
    return known
  }
  const id = newId("usr")
  const key = await createKey(tx, id, id)
  await tx`
    INSERT INTO users (id, email, created_at, unlimited)
    VALUES (${id}, ${lockText(key, email)}, ${Date.now()}, ${unlimited})`
  return id
}

/** False when the user already has a key: recordings are sealed to it, so it can't be replaced. */
export async function setPublicKey(db: Db, userId: string, publicKey: Uint8Array): Promise<boolean> {
  const { count } = await db`UPDATE users SET public_key = ${publicKey} WHERE id = ${userId} AND public_key IS NULL`
  return count > 0
}

/**
 * Gives the account's next number to a change, and tells every server about it. Only in the transaction that makes the
 * change: the next one waits for that to end, so whoever has read a number has missed none before it.
 */
export async function nextNumber(tx: Db, userId: string): Promise<number> {
  const [row] = await tx<{ last_number: number }[]>`
    UPDATE users SET last_number = last_number + 1 WHERE id = ${userId} RETURNING last_number`
  await notify(tx, { kind: "changed", userId })
  return row!.last_number
}

/** Everything else that changes something of this account waits until `tx` ends. False when it is gone. */
export async function lockUser(tx: Db, userId: string): Promise<boolean> {
  const { count } = await tx`SELECT 1 FROM users WHERE id = ${userId} FOR UPDATE`
  return count > 0
}

/** With everything that is theirs, except the sealed audio: that is left for `Recordings.sweep`. */
export async function deleteUser(sql: Sql, { id, email }: User): Promise<void> {
  await sql.begin(async (tx) => {
    await takeTurns(tx, "addresses")
    await lockUser(tx, id)
    await tx`
      INSERT INTO abandoned_blobs (key) SELECT audio_key FROM recordings WHERE user_id = ${id} ON CONFLICT DO NOTHING`
    await dropInvites(tx, email)
    await tx`DELETE FROM users WHERE id = ${id}`
    await notify(tx, { kind: "deleted", userId: id })
  })
}
