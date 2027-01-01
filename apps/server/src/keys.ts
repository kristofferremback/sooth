import type { Database } from "bun:sqlite"
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import type { Blobs } from "./blobs"
import { describeError, type Log } from "./log"

const CIPHER = "aes-256-gcm"
const KEY_BYTES = 32
const NONCE_BYTES = 12
const TAG_BYTES = 16
const FOLDER = "keys/"
const EXTENSION = ".key"
const copyName = (id: string) => `${FOLDER}${id}${EXTENSION}`
/** How many copies are written or read at the same time. */
const BATCH = 50
const CHECKED = 20

/** Why a new server couldn't start from the backup. Its code is all that gets logged. */
export class BackupError extends Error {
  constructor(readonly code: "restore_failed" | "damaged" | "old" | "key_missing" | "key_differs") {
    super(code)
  }
}

/**
 * The server's own lock on everything personal in the database. Each account has a key, and so does each recording and
 * invite of it, whose ids start with the account's, and everyone on the waitlist. The database is backed up without the keys, so destroying a key
 * also makes every backup of what it locked unreadable, at once.
 *
 * They are used from `local`, which stays on this machine. Each has one copy in the blob storage, for when this machine
 * is lost, that is deleted with it.
 */
export class Keys {
  private copying: Promise<void> | null = null
  private retry: Timer | undefined
  private closed = false

  private constructor(
    private readonly local: Database,
    private readonly blobs: Blobs,
    private readonly retryMs: number,
    private readonly log: Log,
  ) {}

  /** Gets every key from its copy on a machine that has none yet. */
  static async open(local: Database, blobs: Blobs, retryMs: number, log: Log): Promise<Keys> {
    if (!local.query("SELECT 1 FROM sqlite_master WHERE name = 'keys'").get()) {
      const names = await blobs.list(FOLDER)
      const copies: [id: string, key: Uint8Array][] = []
      for (let at = 0; at < names.length; at += BATCH) {
        const batch = names.slice(at, at + BATCH)
        copies.push(
          ...(await Promise.all(
            batch.map(async (name): Promise<[string, Uint8Array]> => [
              name.slice(FOLDER.length, -EXTENSION.length),
              await blobs.get(name),
            ]),
          )),
        )
      }
      local.transaction(() => {
        local.run("CREATE TABLE keys (id TEXT PRIMARY KEY, key BLOB NOT NULL) STRICT")
        // The ids whose copy may differ from what is here.
        local.run("CREATE TABLE uncopied_keys (id TEXT PRIMARY KEY) STRICT")
        const insert = local.query("INSERT INTO keys (id, key) VALUES (?, ?)")
        for (const copy of copies) insert.run(...copy)
      })()
      log("keys_restored", { count: copies.length })
    }
    const keys = new Keys(local, blobs, retryMs, log)
    keys.copy()
    return keys
  }

  /** Changes nothing when it has one. */
  create(id: string): void {
    this.local.transaction(() => {
      this.local.query("INSERT OR IGNORE INTO keys (id, key) VALUES (?, ?)").run(id, randomBytes(KEY_BYTES))
      this.local.query("INSERT OR IGNORE INTO uncopied_keys (id) VALUES (?)").run(id)
    })()
    this.copy()
  }

  /** With the keys of everything that is part of it. Nothing they locked can ever be read again. */
  destroy(id: string): void {
    this.local.transaction(() => {
      this.local
        .query("INSERT OR IGNORE INTO uncopied_keys (id) SELECT id FROM keys WHERE id = ?1 OR id GLOB ?1 || '/*'")
        .run(id)
      this.local.query("DELETE FROM keys WHERE id = ?1 OR id GLOB ?1 || '/*'").run(id)
    })()
    this.copy()
  }

  has(id: string): boolean {
    return this.find(id) !== null
  }

  lock(id: string, bytes: Uint8Array): Uint8Array {
    const key = this.find(id)
    if (!key) throw new Error("There is no key to lock this with")
    const nonce = randomBytes(NONCE_BYTES)
    const cipher = createCipheriv(CIPHER, key, nonce)
    return Buffer.concat([nonce, cipher.update(bytes), cipher.final(), cipher.getAuthTag()])
  }

  unlock(id: string, locked: Uint8Array): Buffer {
    const key = this.find(id)
    if (!key) throw new Error("The key to unlock this with is gone")
    const end = locked.length - TAG_BYTES
    const decipher = createDecipheriv(CIPHER, key, locked.subarray(0, NONCE_BYTES))
    decipher.setAuthTag(locked.subarray(end))
    return Buffer.concat([decipher.update(locked.subarray(NONCE_BYTES, end)), decipher.final()])
  }

  lockText(id: string, text: string): string {
    return Buffer.from(this.lock(id, Buffer.from(text))).toString("base64")
  }

  unlockText(id: string, locked: string): string {
    return this.unlock(id, Buffer.from(locked, "base64")).toString()
  }

  /** Throws when a machine that has only the copies couldn't open everything. Reads a few of them, not all. */
  async checkCopies(): Promise<void> {
    const ids = this.local
      .query<{ id: string }, []>("SELECT id FROM keys ORDER BY random()")
      .all()
      .map(({ id }) => id)
    const copies = new Set(await this.blobs.list(FOLDER))
    // It may have been destroyed since.
    if (ids.some((id) => !copies.has(copyName(id)) && this.has(id))) throw new BackupError("key_missing")
    for (const id of ids.slice(0, CHECKED)) {
      const copy = await this.blobs.get(copyName(id)).catch(() => null)
      const key = this.find(id)
      if (key && !(copy && Buffer.from(key).equals(copy))) throw new BackupError("key_differs")
    }
  }

  /** Lets the copies that are being written finish. The rest are written after the next start. */
  async close(): Promise<void> {
    this.closed = true
    clearTimeout(this.retry)
    await this.copying
  }

  private find(id: string): Uint8Array | null {
    return this.local.query<{ key: Uint8Array }, [string]>("SELECT key FROM keys WHERE id = ?").get(id)?.key ?? null
  }

  private copy(): void {
    clearTimeout(this.retry)
    this.copying ??= this.copyAll()
  }

  /** Leaves `copying` in the same step as it finds nothing more to do, so no change is missed. */
  private async copyAll(): Promise<void> {
    // The change that asked for this may be part of a larger one that isn't done.
    await Promise.resolve()
    try {
      while (!this.closed) {
        const ids = this.local
          .query<{ id: string }, [number]>("SELECT id FROM uncopied_keys LIMIT ?")
          .all(BATCH)
          .map(({ id }) => id)
        if (!ids.length) break
        // All of them end before another try, or a slow write could bring back the copy of a key destroyed since.
        const results = await Promise.allSettled(ids.map((id) => this.copyOne(id)))
        const failed = results.find((result) => result.status === "rejected")
        if (failed) throw failed.reason
      }
    } catch (error) {
      this.log("key_copy_failed", describeError(error))
      if (!this.closed) this.retry = setTimeout(() => this.copy(), this.retryMs)
    }
    this.copying = null
  }

  private async copyOne(id: string): Promise<void> {
    const key = this.find(id)
    await (key ? this.blobs.put(copyName(id), key) : this.blobs.delete(copyName(id)))
    // It may have been destroyed while its copy was written. Then the copy has to go too.
    const now = this.find(id)
    if (key && now ? Buffer.from(key).equals(now) : key === now) {
      this.local.query("DELETE FROM uncopied_keys WHERE id = ?").run(id)
    }
  }
}
