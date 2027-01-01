import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import type { Db } from "./db"

const CIPHER = "aes-256-gcm"
const KEY_BYTES = 32
const NONCE_BYTES = 12
const TAG_BYTES = 16

/**
 * The server's own lock on everything personal in the database. Each account has a key, under the account's id, and so
 * does each recording and invite of it, whose ids start with that, and everyone on the waitlist. The backups of the
 * database don't have the keys, and there is only one copy of those, which is replaced all the time: see apps/backup.
 * So what a key locked can soon not be read in any backup either, once the key is destroyed.
 *
 * A key goes with the account it belongs to. Whoever deletes anything else that has one destroys it.
 */
export async function createKey(tx: Db, id: string, userId: string | null): Promise<Uint8Array> {
  const key = randomBytes(KEY_BYTES)
  await tx`INSERT INTO keys (id, user_id, key) VALUES (${id}, ${userId}, ${key})`
  return key
}

/** Nothing it locked can ever be read again. */
export const destroyKey = (tx: Db, id: string) => tx`DELETE FROM keys WHERE id = ${id}`

export function lock(key: Uint8Array, bytes: Uint8Array): Buffer {
  const nonce = randomBytes(NONCE_BYTES)
  const cipher = createCipheriv(CIPHER, key, nonce)
  return Buffer.concat([nonce, cipher.update(bytes), cipher.final(), cipher.getAuthTag()])
}

export function unlock(key: Uint8Array, locked: Uint8Array): Buffer {
  const end = locked.length - TAG_BYTES
  const decipher = createDecipheriv(CIPHER, key, locked.subarray(0, NONCE_BYTES))
  decipher.setAuthTag(locked.subarray(end))
  return Buffer.concat([decipher.update(locked.subarray(NONCE_BYTES, end)), decipher.final()])
}

export const lockText = (key: Uint8Array, text: string) => lock(key, Buffer.from(text)).toString("base64")
export const unlockText = (key: Uint8Array, locked: string) => unlock(key, Buffer.from(locked, "base64")).toString()
