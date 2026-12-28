import { fromBase64, open, recordingAad } from "@sooth/crypto"
import type { RecordingPayload, RecordingSummary } from "@sooth/protocol"
import type { Api } from "./api"

export type OpenedRecording = Omit<RecordingSummary, "payload"> & RecordingPayload

export async function openRecording(
  privateKey: CryptoKey,
  userId: string,
  { payload, ...summary }: RecordingSummary,
): Promise<OpenedRecording> {
  const opened = await open(privateKey, fromBase64(payload), recordingAad(userId, summary.id, "payload"))
  return { ...summary, ...(JSON.parse(new TextDecoder().decode(opened)) as RecordingPayload) }
}

/** Where `query` is in what was written, or else in what was said. */
export function findInRecording(
  { text, raw }: OpenedRecording,
  query: string,
): { voice: "written" | "said"; text: string; at: number } | null {
  const needle = query.toLowerCase()
  for (const [voice, candidate] of [["written", text], ["said", raw]] as const) {
    const at = candidate.toLowerCase().indexOf(needle)
    if (at >= 0) return { voice, text: candidate, at }
  }
  return null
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
