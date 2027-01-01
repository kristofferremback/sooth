import type { Change } from "@sooth/protocol"
import { atOneMoment, type Sql } from "./db"
import { piecesAfter } from "./pieces"
import { recordingsAfter } from "./recordings"

/** In order. */
export function changesAfter(sql: Sql, userId: string, number: number, limit: number): Promise<Change[]> {
  return atOneMoment(sql, async (tx) =>
    [...(await piecesAfter(tx, userId, number, limit)), ...(await recordingsAfter(tx, userId, number, limit))]
      .sort((a, b) => a.number - b.number)
      .slice(0, limit),
  )
}
