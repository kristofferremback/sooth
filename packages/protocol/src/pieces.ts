import * as z from "zod"
import type { RecordingSummary } from "./api"

/**
 * Everything an account has is stored in sealed pieces, which only its own devices can open: one for each custom word,
 * one for the choice of models, one for the instructions, and one for each take. Every change to any of them gets the
 * account's next `number`. A device that has everything up to a number only needs what came after it.
 */
export interface Piece {
  /** Made by the device from what the piece is for, so that the same word is the same piece on every device. */
  id: string
  /** Goes up by one with every change. It is sealed in with the content, so an old one can't pass for a new one. */
  version: number
  /** Base64 of what `PieceBox.seal` made. Null when it was deleted. */
  content: string | null
}

export const PIECE_ID = /^[\w-]{22}$/
/** What `PUT /api/pieces/:id` takes. Answers `piece_changed` unless `version` is the next one. */
export const newPieceSchema = z.object({
  version: z.int().min(1),
  content: z.base64().min(1).max(24_000).nullable(),
})
export type NewPiece = z.infer<typeof newPieceSchema>

/** What `GET /api/pieces?after=` answers: those that changed after that number, and the number they go up to. */
export interface Pieces {
  number: number
  pieces: Piece[]
}

export type Change =
  | { number: number; kind: "piece"; piece: Piece }
  | { number: number; kind: "take"; take: RecordingSummary }
  | { number: number; kind: "deletedTake"; id: string }

/**
 * Changes as they happen, over `GET /api/live` (WebSocket). The device says up to which number it has everything. It gets
 * what came after that, and has to ask again as long as there is `more`. From then on every change comes by itself.
 *
 * The server also sends `alive` every 25 seconds.
 */
export const liveRequestSchema = z.object({ after: z.int().min(0) })
export type LiveRequest = z.infer<typeof liveRequestSchema>
export type LiveMessage = { type: "alive" } | { type: "changes"; changes: Change[]; more: boolean }
