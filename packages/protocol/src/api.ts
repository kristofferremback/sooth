import * as z from "zod"
import {
  cleanupLevelSchema,
  usedCleanupSchema,
  usedTranscriptionSchema,
  type CleanupLevel,
  type UsedCleanup,
  type UsedTranscription,
} from "./settings"
import type { TakeContext, TakeResult } from "./take"

/** JSON over HTTP. Errors are `{ error: { code, message } }` with a 4xx or 5xx status. */
export interface ApiError {
  error: { code: string; message: string }
}

/** Of speech, for someone who wasn't invited. A recording that starts before it is used up can be finished. */
export const FREE_MONTHLY_MS = 60 * 60_000
export interface FreeAllowance {
  usedMs: number
  limitMs: number
  renewsAt: number
}

export interface Me {
  id: string
  email: string
  /** Owners can invite. */
  owner: boolean
  /** Base64 X25519 public key, or null before the first browser sign-in has made one. */
  publicKey: string | null
  /** A passkey has a copy of the recovery key, which `GET /api/passkeys` gives. */
  hasPasskey: boolean
  /** Null for someone without a limit. */
  free: FreeAllowance | null
}

export const deviceKindSchema = z.enum(["cli", "android", "mac", "linux"])
export type DeviceKind = z.infer<typeof deviceKindSchema>
/** A browser signs in by itself, and only asks an unlocked one of the same account for the recovery key. */
export const requestKindSchema = z.enum([...deviceKindSchema.options, "browser"])
export type RequestKind = z.infer<typeof requestKindSchema>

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
export const deviceStartSchema = z.object({ name: deviceNameSchema, kind: requestKindSchema })
/**
 * The device shows `userCode`, opens `approveUrl` in a browser and polls with `deviceCode`. With a public key of its own
 * in the link (see link.ts) it may also get the recovery key.
 */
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
  | {
      status: "approved"
      token: string
      userId: string
      email: string
      publicKey: string | null
      /** The recovery key, locked with the public key in the link. Null when that browser had none or saw no link. */
      sealedKey: string | null
    }
  /** What a browser gets, as it has no use for a token. */
  | { status: "unlocked"; sealedKey: string }
export interface DeviceRequest {
  userCode: string
  name: string
  kind: RequestKind
}
export const deviceAnswerSchema = z.object({
  userCode: z.string().min(1),
  allow: z.boolean(),
  sealedKey: z.base64().min(1).max(400).nullable(),
})
export type DeviceAnswer = z.infer<typeof deviceAnswerSchema>

/** A browser's own passkey (WebAuthn with the PRF extension) makes the key that `lockedKey` is locked with. */
export const newPasskeySchema = z.object({
  /** The credential's, in base64url. */
  id: z.string().regex(/^[\w-]{1,1400}$/),
  /** The browser that made it, for people to tell them apart. */
  name: deviceNameSchema,
  /** The recovery key, base64. */
  lockedKey: z.base64().min(1).max(1_000),
})
export type NewPasskey = z.infer<typeof newPasskeySchema>
export type Passkey = NewPasskey & { createdAt: number }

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

/** Someone who signed in without an invite. */
export interface Waiting {
  id: string
  email: string
  createdAt: number
}

/** What was asked of one model in a period. */
export interface UsageLine {
  kind: "speech" | "tidyUp"
  model: UsedTranscription | UsedCleanup
  takes: number
  /** Of audio for speech, and otherwise 0. */
  audioMs: number
  /** For the tidy-up, and otherwise 0. */
  inputTokens: number
  outputTokens: number
  costUsd: number
}
export interface PersonUsage {
  /** Null for everyone who deleted their account, together. */
  email: string | null
  lines: UsageLine[]
}

/** What a recording's sealed `payload` decrypts to. */
export interface RecordingPayload extends TakeResult {
  words: string[]
  context: TakeContext
}

export interface RecordingSummary {
  id: string
  /** The number of the change that added it, so the order that the server got them in. */
  place: number
  createdAt: number
  durationMs: number
  transcriptionModel: UsedTranscription
  cleanupModel: UsedCleanup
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
  payload: z.base64().max(2_000_000),
  transcriptionModel: usedTranscriptionSchema,
  cleanupModel: usedCleanupSchema,
  cleanupLevel: cleanupLevelSchema,
})
export type NewPayload = z.infer<typeof newPayloadSchema>

export interface LatestVersion {
  /** Such as "1.2.0". Null when nothing was released, or nobody knows. */
  version: string | null
  /** The Mac app itself. This is the name that macOS's updater looks for, which asks here as well. */
  url: string | null
}

export interface RecordingPage {
  recordings: RecordingSummary[]
  /** Pass as `before` for the next page. */
  next: string | null
}
