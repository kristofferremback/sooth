import { Database } from "bun:sqlite"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as wait } from "node:timers/promises"
import { DATABASE_FILE, type Store } from "./db"
import { BackupError } from "./keys"
import { describeError, type Log } from "./log"
import type { Timing } from "./timing"

const HOUR = 60 * 60_000
const EVERY_MS = 23 * HOUR
/** One that failed has been tried again many times by then. */
const TOO_LONG_MS = 26 * HOUR

/** Puts the newest backup of the database in a new file. */
export type RestoreBackup = (to: string, signal: AbortSignal) => Promise<void>

/** As entrypoint.sh does it on an empty volume. */
export const restoreWithLitestream =
  (dataDir: string): RestoreBackup =>
  async (to, signal) => {
    const command = ["litestream", "restore", "-o", to, join(dataDir, DATABASE_FILE)]
    const code = await Bun.spawn(command, { stdout: "ignore", stderr: "inherit", signal }).exited
    if (code !== 0) throw new BackupError("restore_failed")
  }

/**
 * Restores the backup once a day, next to the real database, and throws it away again. A backup that nobody restores
 * fails unnoticed. The database itself says when that last worked, so a restart doesn't matter.
 */
export class BackupCheck {
  private readonly stopping = new AbortController()
  private readonly timer: Timer
  private running: Promise<void> | null = null

  constructor(
    private readonly store: Store,
    private readonly restore: RestoreBackup,
    private readonly timing: Timing,
    private readonly log: Log,
  ) {
    this.timer = setInterval(() => {
      if (this.workedWithin(EVERY_MS)) return
      this.running ??= this.check()
        .catch((error) => {
          if (!this.stopping.signal.aborted) log("backup_check_failed", describeError(error))
        })
        .finally(() => (this.running = null))
    }, timing.backupLookMs)
  }

  get works(): boolean {
    return this.workedWithin(TOO_LONG_MS)
  }

  async stop(): Promise<void> {
    clearInterval(this.timer)
    this.stopping.abort()
    await this.running
  }

  private workedWithin(ms: number): boolean {
    const row = this.store.db.query<{ worked_at: number | null }, []>("SELECT worked_at FROM backup_check").get()
    return !!row?.worked_at && Date.now() - row.worked_at < ms
  }

  private async check(): Promise<void> {
    const { signal } = this.stopping
    const { db, keys } = this.store
    const folder = await mkdtemp(join(tmpdir(), "sooth-backup-"))
    try {
      const mark = Date.now()
      db.query("INSERT INTO backup_check (id, marked_at) VALUES (1, ?1) ON CONFLICT DO UPDATE SET marked_at = ?1").run(
        mark,
      )
      await wait(this.timing.backupCopyMs, undefined, { signal })
      const file = join(folder, DATABASE_FILE)
      await this.restore(file, signal)
      const restored = new Database(file)
      try {
        const { quick_check } = restored.query<{ quick_check: string }, []>("PRAGMA quick_check(1)").get()!
        if (quick_check !== "ok") throw new BackupError("damaged")
        const row = restored.query<{ marked_at: number }, []>("SELECT marked_at FROM backup_check").get()
        if (row?.marked_at !== mark) throw new BackupError("old")
      } finally {
        restored.close()
      }
      await keys.checkCopies()
      signal.throwIfAborted()
      db.query("UPDATE backup_check SET worked_at = ?").run(Date.now())
      this.log("backup_check_worked", { ms: Date.now() - mark })
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }
}
