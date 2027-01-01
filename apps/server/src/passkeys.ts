import { fromBase64, toBase64 } from "@sooth/crypto"
import type { NewPasskey, Passkey } from "@sooth/protocol"
import type { Db, Sql } from "./db"
import { HttpError } from "./http"
import { lock, lockText, unlock, unlockText } from "./keys"
import { lockUser, type User } from "./users"

const PASSKEYS_MAX = 20

/**
 * Copies of the recovery key, each locked with a key that only its passkey can make. Nobody signs in with them, so the
 * server has nothing to check about them.
 */
export async function listPasskeys(db: Db, { id, key }: User): Promise<Passkey[]> {
  const rows = await db<(Omit<Passkey, "lockedKey"> & { lockedKey: Uint8Array })[]>`
    SELECT id, name, locked_key AS "lockedKey", created_at AS "createdAt" FROM passkeys
    WHERE user_id = ${id} ORDER BY created_at DESC`
  return rows.map((passkey) => ({
    ...passkey,
    name: unlockText(key, passkey.name),
    lockedKey: toBase64(unlock(key, passkey.lockedKey)),
  }))
}

export async function hasPasskey(db: Db, { id }: User): Promise<boolean> {
  const { count } = await db`SELECT 1 FROM passkeys WHERE user_id = ${id} LIMIT 1`
  return count > 0
}

export async function addPasskey(sql: Sql, user: User, { id, name, lockedKey }: NewPasskey): Promise<void> {
  await sql.begin(async (tx) => {
    await lockUser(tx, user.id)
    const { count } = await tx`SELECT 1 FROM passkeys WHERE user_id = ${user.id}`
    if (count >= PASSKEYS_MAX) throw new HttpError(400, "too_many_passkeys", "There is no more room")
    await tx`
      INSERT INTO passkeys (id, user_id, name, locked_key, created_at)
      VALUES (${id}, ${user.id}, ${lockText(user.key, name)}, ${lock(user.key, fromBase64(lockedKey))}, ${Date.now()})`
  })
}

export async function deletePasskey(db: Db, userId: string, id: string): Promise<boolean> {
  const { count } = await db`DELETE FROM passkeys WHERE id = ${id} AND user_id = ${userId}`
  return count > 0
}
