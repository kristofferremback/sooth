import type { Database } from "bun:sqlite"
import {
  changeWords,
  DEFAULT_SETTINGS,
  settingsSchema,
  WORDS_MAX,
  type Settings,
  type WordsChange,
} from "@sooth/protocol"
import { HttpError } from "./http"
import { newId } from "./ids"

export interface User {
  id: string
  email: string
  publicKey: Uint8Array | null
  settings: Settings
}

interface UserRow {
  id: string
  email: string
  public_key: Uint8Array | null
  settings: string
}

/** The column holds only what the user changed, so new defaults reach everyone else. */
function toUser(row: UserRow): User {
  const settings = settingsSchema.parse({ ...DEFAULT_SETTINGS, ...JSON.parse(row.settings) })
  return { id: row.id, email: row.email, publicKey: row.public_key, settings }
}

export function findUser(db: Database, id: string): User | null {
  const row = db.query<UserRow, [string]>("SELECT id, email, public_key, settings FROM users WHERE id = ?").get(id)
  return row && toUser(row)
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

export function patchSettings(db: Database, userId: string, patch: Partial<Settings>): Settings {
  db.query("UPDATE users SET settings = json_patch(settings, ?) WHERE id = ?").run(JSON.stringify(patch), userId)
  return findUser(db, userId)!.settings
}

/** Works on the words as they are now, so that two devices can change them at once. */
export function updateWords(db: Database, userId: string, change: WordsChange): Settings {
  return db.transaction(() => {
    const words = changeWords(findUser(db, userId)!.settings.words, change)
    if (words.length > WORDS_MAX) {
      throw new HttpError(400, "too_many_words", `There is room for ${WORDS_MAX} words. Remove some first.`)
    }
    return patchSettings(db, userId, { words })
  })()
}
