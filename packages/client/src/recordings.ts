import { fromBase64, open, recordingAad, seal, toBase64 } from "@sooth/crypto"
import type { OpenedRecording, RecordingPayload, RecordingSummary } from "@sooth/protocol"
import type { Api } from "./api"

export async function openRecording(
  privateKey: CryptoKey,
  userId: string,
  { payload, ...summary }: RecordingSummary,
): Promise<OpenedRecording> {
  const opened = await open(privateKey, fromBase64(payload), recordingAad(userId, summary.id, "payload"))
  return { ...summary, ...(JSON.parse(new TextDecoder().decode(opened)) as RecordingPayload) }
}

/** What `openRecording` opens again. */
export async function sealPayload(
  publicKey: Uint8Array,
  userId: string,
  id: string,
  payload: RecordingPayload,
): Promise<string> {
  const text = new TextEncoder().encode(JSON.stringify(payload))
  return toBase64(await seal(publicKey, text, recordingAad(userId, id, "payload")))
}

/** An Ogg Opus file. */
export async function fetchAudio(
  api: Api,
  privateKey: CryptoKey,
  userId: string,
  id: string,
): Promise<Uint8Array<ArrayBuffer>> {
  return open(privateKey, await api.sealedAudio(id), recordingAad(userId, id, "audio"))
}
