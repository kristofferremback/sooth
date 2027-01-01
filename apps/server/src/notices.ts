import type { Db, Sql } from "./db"

const CHANNEL = "sooth"

/** What one server tells all of them, itself included. */
export type Notice =
  /** Something of this account changed. */
  | { kind: "changed"; userId: string }
  /** It must not hear any more. The device is null for the account's browsers, as they can't be told apart. */
  | { kind: "signedOut"; userId: string; deviceId: string | null }
  /** Another server may be saving what it got of this take before the connection broke. */
  | { kind: "cancelled"; userId: string; takeId: string }
  /** Nothing of this account may go on. */
  | { kind: "deleted"; userId: string }

/** In a transaction, it is told once that has worked. */
export const notify = (db: Db, notice: Notice) => db`SELECT pg_notify(${CHANNEL}, ${JSON.stringify(notice)})`

/** Calls `onGap` when it listens again after the connection broke, as it may have missed some. */
export async function listen(sql: Sql, onNotice: (notice: Notice) => void, onGap: () => void): Promise<void> {
  let listening = false
  await sql.listen(
    CHANNEL,
    (notice) => onNotice(JSON.parse(notice) as Notice),
    () => {
      if (listening) onGap()
      listening = true
    },
  )
}
