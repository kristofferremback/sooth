import type { Database } from "bun:sqlite"
import type { Change } from "@sooth/protocol"

/** Gives the account's next number to a change. Only in the transaction that makes it, so that no number goes missing. */
export function nextNumber(db: Database, userId: string): number {
  return db
    .query<{ last_number: number }, [string]>(
      "UPDATE users SET last_number = last_number + 1 WHERE id = ? RETURNING last_number",
    )
    .get(userId)!.last_number
}

export type Publish = (userId: string, change: Change) => void
