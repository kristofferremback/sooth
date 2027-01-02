import * as z from "zod"
import { settingsSchema } from "./settings"
import { PHRASE_MAX_LENGTH, SNIPPETS_MAX } from "./snippets"

/**
 * One take over `GET /api/take` (WebSocket, with a device's bearer token in the Authorization header or a browser's cookie).
 *
 * The client keeps the whole take until it receives `saved`. Audio is mono 16 kHz s16le PCM.
 * Every binary frame starts with a uint32 LE byte offset into the take, so the client can resend
 * after a dropped connection: it reopens the socket, sends the same `start`, and continues from the
 * `received` offset in `ready`. A server that lost the take answers 0 and gets all of it again.
 *
 * The server sends `alive` every 5 seconds for as long as the socket is open, whatever else it sends. A client that has
 * heard nothing for 15 seconds treats the connection as dropped.
 */
export const SAMPLE_RATE = 16_000
export const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000
export const FRAME_MS = 100
export const FRAME_HEADER_BYTES = 4
export const MAX_TAKE_MS = 60 * 60 * 1000
export const MAX_FRAME_AUDIO_BYTES = 256 * 1024

export const CONTEXT_TERMS_MAX = 200
export const CONTEXT_TEXT_MAX = 2_000
/** What is longer can't be changed by voice, so that nothing of it gets lost. */
export const CONTEXT_SELECTED_MAX = 4_000

export const takeContextSchema = z.object({
  /** Names and identifiers read off the screen. */
  terms: z.array(z.string().trim().min(1).max(80)).max(CONTEXT_TERMS_MAX).default([]),
  /** Text around the insertion point in the focused field. */
  before: z.string().max(CONTEXT_TEXT_MAX).default(""),
  after: z.string().max(CONTEXT_TEXT_MAX).default(""),
  /** The text takes its place, and may be this with a change that was asked for. All of it, or nothing. */
  selected: z.string().max(CONTEXT_SELECTED_MAX).default(""),
  app: z.string().max(200).default(""),
})
export type TakeContext = z.infer<typeof takeContextSchema>

/** What a text is tidied up with, besides what was said. */
const tidyingSchema = z.object({
  context: takeContextSchema.prefault({}),
  /** The server can't open the account's settings, so the device sends them along. What is left out has its default. */
  settings: settingsSchema.partial().prefault({}),
  /** What someone can say to have something else put there. The device knows what: the text gets a mark for it. */
  phrases: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(PHRASE_MAX_LENGTH)
        .regex(/^[^⟦⟧\n]+$/),
    )
    .max(SNIPPETS_MAX + 1)
    .default([]),
})

export const TAKE_ID = /^take_[0-9a-z]{16,40}$/
export const startMessageSchema = tidyingSchema.extend({
  type: z.literal("start"),
  takeId: z.string().regex(TAKE_ID),
  save: z.boolean().default(true),
  /** Only for a gateway, which doesn't know whose device this is. */
  sealTo: z.object({ userId: z.string().min(1).max(100), publicKey: z.base64().length(44) }).optional(),
})
export const clientMessageSchema = z.discriminatedUnion("type", [
  startMessageSchema,
  /** The take is complete at `bytes`; the server finishes once it has received them all. */
  z.object({ type: z.literal("finish"), bytes: z.number().int().nonnegative() }),
  z.object({ type: z.literal("cancel") }),
])
export type StartMessage = z.infer<typeof startMessageSchema>
export type StartMessageInput = z.input<typeof startMessageSchema>
export type ClientMessage = z.infer<typeof clientMessageSchema>

export type CleanupOutcome = "cleaned" | "off" | "failed"

export interface TakeResult {
  /** With a mark for each phrase, as `markOf` makes it. */
  text: string
  raw: string
  /** `failed` means some or all of `text` is the transcript as heard. */
  cleanup: CleanupOutcome
}

/** `POST /api/tidy-up`: what was heard once, tidied up with other settings. Nothing of it is saved. An hour of speech fits. */
export const tidyUpSchema = tidyingSchema.extend({ raw: z.string().trim().min(1).max(100_000) })
export type TidyUp = z.infer<typeof tidyUpSchema>
export type TidyUpInput = z.input<typeof tidyUpSchema>
export type TidyUpResult = Omit<TakeResult, "raw">

export interface TidiedText {
  text: string
  covers: number
}

export type TakeErrorCode =
  | "bad_message"
  | "no_public_key"
  | "audio_gap"
  | "transcription_unavailable"
  | "save_failed"
  | "too_many_takes"
  /** This account's own, and what the server gives everyone together. Both until the next month. */
  | "free_hour_used"
  | "free_budget_used"
  | "superseded"

export type ServerMessage =
  | { type: "alive" }
  /** `settled` is everything final so far; a reconnecting client replaces its text with it. */
  | { type: "ready"; received: number; settled: string }
  | { type: "partial"; text: string }
  | { type: "final"; text: string }
  /**
   * The take so far as it would be typed now. `covers` is how many characters of the settled text, which is every final
   * joined by a space, it stands for. Each one replaces the one before, and the latest comes again after `ready`.
   */
  | ({ type: "tidied" } & TidiedText)
  /**
   * Everything settled so far, in place of what it was, because someone else said some of it. `tidied` starts over.
   * Only with `onlyMyVoice`.
   */
  | { type: "changed"; settled: string }
  /** The hour is up: the server finishes the take with what it has. */
  | { type: "limit" }
  /** `languages` has the codes of those that it heard enough of to be sure. */
  | ({ type: "result"; languages: string[] } & TakeResult)
  | { type: "saved"; recordingId: string }
  | { type: "error"; code: TakeErrorCode; message: string }

export function encodeFrame(offset: number, audio: Uint8Array): Uint8Array<ArrayBuffer> {
  const frame = new Uint8Array(FRAME_HEADER_BYTES + audio.length)
  new DataView(frame.buffer).setUint32(0, offset, true)
  frame.set(audio, FRAME_HEADER_BYTES)
  return frame
}

export function decodeFrame(frame: Uint8Array): { offset: number; audio: Uint8Array } | null {
  if (frame.length <= FRAME_HEADER_BYTES || frame.length > FRAME_HEADER_BYTES + MAX_FRAME_AUDIO_BYTES) return null
  const offset = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(0, true)
  return { offset, audio: frame.subarray(FRAME_HEADER_BYTES) }
}
