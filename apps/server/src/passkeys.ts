import { fromBase64, toBase64 } from "@sooth/crypto"
import type { NewPasskey, Passkey } from "@sooth/protocol"
import type { Store } from "./db"
import { HttpError } from "./http"

const PASSKEYS_MAX = 20

/**
 * Copies of the recovery key, each locked with a key that only its passkey can make. Nobody signs in with them, so the
 * server has nothing to check about them.
 */
export function listPasskeys({ db, keys }: Store, userId: string): Passkey[] {
  return db
    .query<Omit<Passkey, "lockedKey"> & { lockedKey: Uint8Array }, [string]>(
      `SELECT id, name, locked_key AS lockedKey, created_at AS createdAt FROM passkeys
       WHERE user_id = ? ORDER BY created_at DESC`,
    )
    .all(userId)
    .map((passkey) => ({
      ...passkey,
      name: keys.unlockText(userId, passkey.name),
      lockedKey: toBase64(keys.unlock(userId, passkey.lockedKey)),
    }))
}

export function addPasskey(store: Store, userId: string, { id, name, lockedKey }: NewPasskey): void {
  const { db, keys } = store
  if (listPasskeys(store, userId).length >= PASSKEYS_MAX) {
    throw new HttpError(400, "too_many_passkeys", "There is no more room")
  }
  db.query("INSERT INTO passkeys (id, user_id, name, locked_key, created_at) VALUES (?, ?, ?, ?, ?)").run(
    id,
    userId,
    keys.lockText(userId, name),
    keys.lock(userId, fromBase64(lockedKey)),
    Date.now(),
  )
}

export function deletePasskey({ db }: Store, userId: string, id: string): boolean {
  return db.query("DELETE FROM passkeys WHERE id = ? AND user_id = ?").run(id, userId).changes > 0
}
