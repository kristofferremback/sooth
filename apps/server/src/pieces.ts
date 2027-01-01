import { fromBase64, toBase64 } from "@sooth/crypto"
import type { Change, NewPiece, Pieces } from "@sooth/protocol"
import { atOneMoment, type Db, type Sql } from "./db"
import { HttpError } from "./http"
import { lock, unlock } from "./keys"
import { nextNumber, type User } from "./users"

/** Well above the words that a device lets anyone have. Deleted ones count, because they stay for the other devices. */
const PIECES_MAX = 5_000

// What the devices of an account write for each other. The server only stores it: see packages/crypto/src/pieces.ts.

type PieceChange = Change & { kind: "piece" }

/** In the order they changed. */
export async function piecesAfter(
  db: Db,
  userId: string,
  after: number,
  limit: number | null = null,
): Promise<PieceChange[]> {
  const rows = await db<{ id: string; number: number; version: number; content: Uint8Array | null; key: Uint8Array }[]>`
    SELECT pieces.id, number, version, content, key FROM pieces JOIN keys ON keys.id = pieces.user_id
    WHERE pieces.user_id = ${userId} AND number > ${after} ORDER BY number LIMIT ${limit}`
  return rows.map(({ id, number, version, content, key }) => ({
    number,
    kind: "piece",
    piece: { id, version, content: content && toBase64(unlock(key, content)) },
  }))
}

export function readPieces(sql: Sql, userId: string, after: number): Promise<Pieces> {
  return atOneMoment(sql, async (tx) => {
    const [user] = await tx<{ number: number }[]>`SELECT last_number AS number FROM users WHERE id = ${userId}`
    if (!user) throw new HttpError(401, "unauthorized", "Sign in first")
    return { number: user.number, pieces: (await piecesAfter(tx, userId, after)).map(({ piece }) => piece) }
  })
}

export async function writePiece(sql: Sql, user: User, id: string, { version, content }: NewPiece): Promise<void> {
  await sql.begin(async (tx) => {
    // First, so that no other server changes it in between.
    const number = await nextNumber(tx, user.id)
    const [known] = await tx<{ version: number }[]>`
      SELECT version FROM pieces WHERE user_id = ${user.id} AND id = ${id}`
    if (version !== (known?.version ?? 0) + 1) {
      throw new HttpError(409, "piece_changed", "Another device changed this first")
    }
    if (!known) {
      const [all] = await tx<{ n: number }[]>`SELECT count(*) AS n FROM pieces WHERE user_id = ${user.id}`
      if (all!.n >= PIECES_MAX) throw new HttpError(400, "too_many_pieces", "There is no more room")
    }
    await tx`
      INSERT INTO pieces (user_id, id, number, version, content)
      VALUES (${user.id}, ${id}, ${number}, ${version}, ${content && lock(user.key, fromBase64(content))})
      ON CONFLICT (user_id, id) DO UPDATE
      SET number = excluded.number, version = excluded.version, content = excluded.content`
  })
}
