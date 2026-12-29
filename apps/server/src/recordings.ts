import type { Database } from "bun:sqlite"
import { fromBase64, recordingAad, seal, toBase64 } from "@sooth/crypto"
import {
  BYTES_PER_MS,
  SAMPLE_RATE,
  type NewPayload,
  type RecordingPage,
  type RecordingPayload,
  type RecordingSummary,
} from "@sooth/protocol"
import type { Blobs } from "./blobs"
import { describeError, type Log } from "./log"

export interface FinishedTake {
  userId: string
  id: string
  publicKey: Uint8Array
  createdAt: number
  pcm: Uint8Array
  models: Pick<RecordingSummary, "transcriptionModel" | "cleanupModel" | "cleanupLevel">
  payload: RecordingPayload
}

const ENCODE_CHUNK_BYTES = 256 * 1024

type SummaryRow = Omit<RecordingSummary, "payload"> & { payload: Uint8Array }

const SUMMARY_COLUMNS = `id, created_at AS createdAt, duration_ms AS durationMs,
  transcription_model AS transcriptionModel, cleanup_model AS cleanupModel, cleanup_level AS cleanupLevel,
  audio_bytes AS audioBytes, payload`

const toSummary = (row: SummaryRow): RecordingSummary => ({ ...row, payload: toBase64(row.payload) })
const audioKey = (userId: string, id: string) => `${userId}/${id}.opus.sealed`

export class Recordings {
  constructor(
    private readonly db: Database,
    private readonly blobs: Blobs,
    private readonly retryDelaysMs: readonly number[],
    private readonly log: Log,
  ) {}

  /** Saving a take that is already saved changes nothing. */
  async save(take: FinishedTake): Promise<void> {
    if (this.find(take.userId, take.id)) return
    const startedAt = performance.now()
    const payload = new TextEncoder().encode(JSON.stringify(take.payload))
    const sealedPayload = await seal(take.publicKey, payload, recordingAad(take.userId, take.id, "payload"))
    const opus = await encodeOpus(take.pcm)
    const sealedAudio = await seal(take.publicKey, opus, recordingAad(take.userId, take.id, "audio"))
    const key = audioKey(take.userId, take.id)
    await this.retry("recording_save", async () => {
      await this.blobs.put(key, sealedAudio)
      this.db
        .query(
          `INSERT INTO recordings (user_id, id, created_at, duration_ms, transcription_model, cleanup_model,
             cleanup_level, audio_key, audio_bytes, payload)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, id) DO NOTHING`,
        )
        .run(
          take.userId,
          take.id,
          take.createdAt,
          Math.round(take.pcm.length / BYTES_PER_MS),
          take.models.transcriptionModel,
          take.models.cleanupModel,
          take.models.cleanupLevel,
          key,
          sealedAudio.length,
          sealedPayload,
        )
    })
    const ms = Math.round(performance.now() - startedAt)
    this.log("recording_saved", { recordingId: take.id, ms, audioBytes: sealedAudio.length })
  }

  list(userId: string, before: { createdAt: number; id: string } | null, limit: number): RecordingPage {
    const rows = this.db
      .query<SummaryRow, [string, number, string, number]>(
        `SELECT ${SUMMARY_COLUMNS} FROM recordings WHERE user_id = ? AND (created_at, id) < (?, ?)
         ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(userId, before?.createdAt ?? Number.MAX_SAFE_INTEGER, before?.id ?? "", limit + 1)
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    return {
      recordings: page.map(toSummary),
      next: last && rows.length > limit ? `${last.createdAt}.${last.id}` : null,
    }
  }

  find(userId: string, id: string): RecordingSummary | null {
    const row = this.db
      .query<SummaryRow, [string, string]>(`SELECT ${SUMMARY_COLUMNS} FROM recordings WHERE user_id = ? AND id = ?`)
      .get(userId, id)
    return row && toSummary(row)
  }

  /** False when there is no such recording. */
  replacePayload(userId: string, id: string, next: NewPayload): boolean {
    const { changes } = this.db
      .query(
        `UPDATE recordings SET payload = ?, transcription_model = ?, cleanup_model = ?, cleanup_level = ?
         WHERE user_id = ? AND id = ?`,
      )
      .run(fromBase64(next.payload), next.transcriptionModel, next.cleanupModel, next.cleanupLevel, userId, id)
    return changes > 0
  }

  /** The sealed Ogg Opus file. */
  async audio(userId: string, id: string): Promise<Uint8Array<ArrayBuffer> | null> {
    const row = this.db
      .query<{ audio_key: string }, [string, string]>("SELECT audio_key FROM recordings WHERE user_id = ? AND id = ?")
      .get(userId, id)
    return row && this.blobs.get(row.audio_key)
  }

  async remove(userId: string, id: string): Promise<void> {
    await this.retry("recording_remove", async () => {
      await this.blobs.delete(audioKey(userId, id))
      this.db.query("DELETE FROM recordings WHERE user_id = ? AND id = ?").run(userId, id)
    })
  }

  private async retry(name: string, attempt: () => Promise<void>): Promise<void> {
    for (const delay of this.retryDelaysMs) {
      try {
        return await attempt()
      } catch (error) {
        this.log(`${name}_retry`, describeError(error))
        await Bun.sleep(delay)
      }
    }
    await attempt()
  }
}

/** Mono 32 kbit/s Ogg Opus, piped through ffmpeg so that the audio never touches a file. */
export async function encodeOpus(pcm: Uint8Array): Promise<Uint8Array> {
  const input = ["-f", "s16le", "-ar", String(SAMPLE_RATE), "-ac", "1", "-i", "pipe:0"]
  const output = ["-c:a", "libopus", "-b:a", "32k", "-f", "ogg", "pipe:1"]
  const ffmpeg = Bun.spawn(["ffmpeg", "-hide_banner", "-loglevel", "error", ...input, ...output], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  })
  const encoded = collect(ffmpeg.stdout)
  // Waiting for ffmpeg to take each piece keeps a second copy of an hour of audio out of memory.
  for (let at = 0; at < pcm.length; at += ENCODE_CHUNK_BYTES) {
    ffmpeg.stdin.write(pcm.subarray(at, at + ENCODE_CHUNK_BYTES))
    await ffmpeg.stdin.flush()
  }
  await ffmpeg.stdin.end()
  if ((await ffmpeg.exited) !== 0) throw new Error("ffmpeg failed to encode the recording")
  return encoded
}

/** Bun reads each of the few kB that ffmpeg writes at a time into 256 kB, so keeping what it gives takes a gigabyte. */
async function collect(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  const reader = stream.getReader()
  for (let read = await reader.read(); !read.done; read = await reader.read()) chunks.push(read.value.slice())
  return Buffer.concat(chunks)
}
