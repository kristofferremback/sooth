import { fromBase64, toBase64 } from "@sooth/crypto"
import type { Change, NewPiece, Pieces as PiecesAnswer } from "@sooth/protocol"
import { nextNumber, type Publish } from "./changes"
import type { Store } from "./db"
import { HttpError } from "./http"

/** Well above the words that a device lets anyone have. Deleted ones count, because they stay for the other devices. */
const PIECES_MAX = 5_000

interface PieceRow {
  id: string
  number: number
  version: number
  content: Uint8Array | null
}
type PieceChange = Change & { kind: "piece" }

/** What the devices of an account write for each other. The server only stores it: see packages/crypto/src/pieces.ts. */
export class Pieces {
  constructor(
    private readonly store: Store,
    private readonly publish: Publish,
  ) {}

  /** In the order they changed. */
  after(userId: string, number: number, limit = -1): PieceChange[] {
    return this.store.db
      .query<PieceRow, [string, number, number]>(
        `SELECT id, number, version, content FROM pieces WHERE user_id = ? AND number > ? ORDER BY number LIMIT ?`,
      )
      .all(userId, number, limit)
      .map(({ number, content, ...piece }) => ({
        number,
        kind: "piece",
        piece: { ...piece, content: content && toBase64(this.store.keys.unlock(userId, content)) },
      }))
  }

  answer(userId: string, after: number): PiecesAnswer {
    return this.store.db.transaction(() => {
      const { last_number: number } = this.store.db
        .query<{ last_number: number }, [string]>("SELECT last_number FROM users WHERE id = ?")
        .get(userId)!
      return { number, pieces: this.after(userId, after).map(({ piece }) => piece) }
    })()
  }

  write(userId: string, id: string, { version, content }: NewPiece): void {
    const number = this.store.db.transaction(() => {
      const known = this.store.db
        .query<{ version: number }, [string, string]>("SELECT version FROM pieces WHERE user_id = ? AND id = ?")
        .get(userId, id)
      if (version !== (known?.version ?? 0) + 1) {
        throw new HttpError(409, "piece_changed", "Another device changed this first")
      }
      if (!known && this.count(userId) >= PIECES_MAX) throw new HttpError(400, "too_many_pieces", "There is no more room")
      const number = nextNumber(this.store.db, userId)
      this.store.db
        .query(
          `INSERT INTO pieces (user_id, id, number, version, content) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (user_id, id) DO UPDATE
           SET number = excluded.number, version = excluded.version, content = excluded.content`,
        )
        .run(userId, id, number, version, content && this.store.keys.lock(userId, fromBase64(content)))
      return number
    })()
    this.publish(userId, { number, kind: "piece", piece: { id, version, content } })
  }

  private count(userId: string): number {
    return this.store.db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM pieces WHERE user_id = ?").get(userId)!.n
  }
}
