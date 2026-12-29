import * as z from "zod"
import {
  cleanupLevelSchema,
  cleanupModelSchema,
  transcriptionModelSchema,
  type CleanupLevel,
  type CleanupModel,
  type TranscriptionModel,
} from "./settings"
import type { TakeContext, TakeResult } from "./take"

/** JSON over HTTP. Errors are `{ error: { code, message } }` with a 4xx or 5xx status. */
export interface ApiError {
  error: { code: string; message: string }
}

export interface Me {
  id: string
  email: string
  /** Owners can invite. */
  owner: boolean
  /** Base64 X25519 public key, or null before the first browser sign-in has made one. */
  publicKey: string | null
}

export const deviceKindSchema = z.enum(["cli", "android", "mac"])
export type DeviceKind = z.infer<typeof deviceKindSchema>

export interface Device {
  id: string
  name: string
  kind: DeviceKind
  createdAt: number
  lastUsedAt: number | null
  current: boolean
}

/** The name is shown to whoever approves the device, so it must stay on its line. */
const deviceNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}\u2028\u2029]*$/u)
export const deviceStartSchema = z.object({ name: deviceNameSchema, kind: deviceKindSchema })
/** The device shows `userCode`, opens `approveUrl` in a browser and polls with `deviceCode`. */
export interface DeviceStart {
  deviceCode: string
  userCode: string
  approveUrl: string
  expiresAt: number
  pollMs: number
}
export type DevicePoll =
  | { status: "pending" }
  | { status: "denied" }
  | { status: "expired" }
  | { status: "approved"; token: string; email: string }
export interface DeviceRequest {
  userCode: string
  name: string
  kind: DeviceKind
}

/** What went wrong on a device: kinds of errors and places in the code, never words. The server only logs it. */
export const diagnosticsSchema = z.object({
  app: z.string().max(100),
  phone: z.string().max(300),
  events: z
    .array(z.object({ at: z.int().min(0).max(8.64e15), kind: z.string().max(40), detail: z.string().max(6_000) }))
    .max(20),
})

export interface Invite {
  token: string
  url: string
  email: string
  createdAt: number
  expiresAt: number
}

/** What was asked of one model in a period. */
export interface UsageLine {
  kind: "speech" | "tidyUp"
  model: TranscriptionModel | CleanupModel
  takes: number
  /** Of audio for speech, and otherwise 0. */
  audioMs: number
  /** For the tidy-up, and otherwise 0. */
  inputTokens: number
  outputTokens: number
  costUsd: number
}
export interface PersonUsage {
  email: string
  lines: UsageLine[]
}

/** What a recording's sealed `payload` decrypts to. */
export interface RecordingPayload extends TakeResult {
  words: string[]
  context: TakeContext
}

export interface RecordingSummary {
  id: string
  createdAt: number
  durationMs: number
  transcriptionModel: TranscriptionModel
  cleanupModel: CleanupModel
  cleanupLevel: CleanupLevel
  audioBytes: number
  /** Base64 of a `seal()` result. */
  payload: string
  /** Of its latest change. See `Change`. */
  number: number
}

/** Its `payload` opened. */
export type OpenedRecording = Omit<RecordingSummary, "payload"> & RecordingPayload

/** What a recording became when it was run again. A device seals it, as the server can't open what is there. */
export const newPayloadSchema = z.object({
  payload: z.base64().max(4_000_000),
  transcriptionModel: transcriptionModelSchema,
  cleanupModel: cleanupModelSchema,
  cleanupLevel: cleanupLevelSchema,
})
export type NewPayload = z.infer<typeof newPayloadSchema>

export interface RecordingPage {
  recordings: RecordingSummary[]
  /** Pass as `before` for the next page. */
  next: string | null
}
