import type { Database } from "bun:sqlite"
import { fromBase64, toBase64 } from "@sooth/crypto"
import type { NewPasskey, Passkey } from "@sooth/protocol"
import { HttpError } from "./http"

const PASSKEYS_MAX = 20

/**
 * Copies of the recovery key, each locked with a key that only its passkey can make. Nobody signs in with them, so the
 * server has nothing to check about them.
 */
export function listPasskeys(db: Database, userId: string): Passkey[] {
  return db
    .query<Omit<Passkey, "lockedKey"> & { lockedKey: Uint8Array }, [string]>(
      `SELECT id, name, locked_key AS lockedKey, created_at AS createdAt FROM passkeys
       WHERE user_id = ? ORDER BY created_at DESC`,
    )
    .all(userId)
    .map((passkey) => ({ ...passkey, lockedKey: toBase64(passkey.lockedKey) }))
}

export function addPasskey(db: Database, userId: string, { id, name, lockedKey }: NewPasskey): void {
  if (listPasskeys(db, userId).length >= PASSKEYS_MAX) {
    throw new HttpError(400, "too_many_passkeys", "There is no more room")
  }
  db.query("INSERT INTO passkeys (id, user_id, name, locked_key, created_at) VALUES (?, ?, ?, ?, ?)").run(
    id,
    userId,
    name,
    fromBase64(lockedKey),
    Date.now(),
  )
}

export function deletePasskey(db: Database, userId: string, id: string): boolean {
  return db.query("DELETE FROM passkeys WHERE id = ? AND user_id = ?").run(id, userId).changes > 0
}
