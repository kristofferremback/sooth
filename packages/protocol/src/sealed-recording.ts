import * as z from "zod"
import { newPayloadSchema } from "./api"
import { MAX_TAKE_MS } from "./take"

/**
 * A recording that a gateway made and sealed for its owner. It has no account of theirs, so one of their devices fetches
 * it there and brings it here with `PUT /api/recordings/:id`, without having to know what is in it.
 */
const sealedAboutSchema = newPayloadSchema.extend({
  createdAt: z.int().min(0).max(8.64e15),
  durationMs: z.int().min(0).max(MAX_TAKE_MS),
})
export type SealedAbout = z.infer<typeof sealedAboutSchema>
export interface SealedRecording {
  about: SealedAbout
  audio: Uint8Array
}

const LENGTH_BYTES = 4

/** How long `about` is as a uint32 LE, `about` in JSON, and then the audio. */
export function packRecording({ about, audio }: SealedRecording): Uint8Array<ArrayBuffer> {
  const json = new TextEncoder().encode(JSON.stringify(about))
  const packed = new Uint8Array(LENGTH_BYTES + json.length + audio.length)
  new DataView(packed.buffer).setUint32(0, json.length, true)
  packed.set(json, LENGTH_BYTES)
  packed.set(audio, LENGTH_BYTES + json.length)
  return packed
}

export function unpackRecording(packed: Uint8Array): SealedRecording | null {
  if (packed.length < LENGTH_BYTES) return null
  const audioAt = LENGTH_BYTES + new DataView(packed.buffer, packed.byteOffset, packed.byteLength).getUint32(0, true)
  if (audioAt > packed.length) return null
  try {
    const about = sealedAboutSchema.parse(JSON.parse(new TextDecoder().decode(packed.subarray(LENGTH_BYTES, audioAt))))
    return { about, audio: packed.subarray(audioAt) }
  } catch {
    return null
  }
}
