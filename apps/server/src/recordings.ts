import { fromBase64, recordingAad, seal, toBase64 } from "@sooth/crypto"
import {
  BYTES_PER_MS,
  SAMPLE_RATE,
  type Change,
  type NewPayload,
  type RecordingPage,
  type RecordingPayload,
  type RecordingSummary,
} from "@sooth/protocol"
import type { SealedRecording } from "@sooth/protocol/sealed-recording"
import type { Blobs } from "./blobs"
import type { Db, Sql } from "./db"
import { HttpError } from "./http"
import { createKey, destroyKey, lock, unlock } from "./keys"
import { describeError, type Log } from "./log"
import { lockUser, nextNumber } from "./users"

export interface FinishedTake {
  userId: string
  id: string
  publicKey: Uint8Array
  createdAt: number
  pcm: Uint8Array
  models: Pick<RecordingSummary, "transcriptionModel" | "cleanupModel" | "cleanupLevel">
  payload: RecordingPayload
}

/** Room for the words, the screen text and what was said, in any script. */
const PAYLOAD_BYTES = 100_000
const PAYLOAD_BYTES_PER_MINUTE = 20_000
/** Twice what `encodeOpus` makes. */
const AUDIO_BYTES = 50_000
const AUDIO_BYTES_PER_SECOND = 8_000
const ENCODE_CHUNK_BYTES = 256 * 1024

interface Row {
  id: string
  place: number
  number: number
  content: Uint8Array
  key: Uint8Array
}
/** What a row has locked. The payload in it is also sealed to a key that the server doesn't have. */
type Content = Omit<RecordingSummary, "id" | "place" | "number">

const keyId = (userId: string, id: string) => `${userId}/${id}`
const audioKey = (userId: string, id: string) => `${userId}/${id}.opus.sealed`

const rowsOf = (db: Db, userId: string) => db`
  SELECT recordings.id, place, number, content, key FROM recordings
  JOIN keys ON keys.id = recordings.user_id || '/' || recordings.id WHERE recordings.user_id = ${userId}`

const lockContent = (key: Uint8Array, content: Content) => lock(key, Buffer.from(JSON.stringify(content)))

function unlockRow({ key, content, ...row }: Row): RecordingSummary {
  return { ...row, ...(JSON.parse(unlock(key, content).toString()) as Content) }
}

async function findRow(db: Db, userId: string, id: string): Promise<Row | undefined> {
  const [row] = await db<Row[]>`${rowsOf(db, userId)} AND recordings.id = ${id}`
  return row
}

/** Whether it is there, or was. */
async function isKnown(db: Db, userId: string, id: string): Promise<boolean> {
  const { count } = await db`
    SELECT 1 FROM recordings WHERE user_id = ${userId} AND id = ${id}
    UNION ALL SELECT 1 FROM deleted_recordings WHERE user_id = ${userId} AND id = ${id}`
  return count > 0
}

/** In the order they changed. */
export async function recordingsAfter(db: Db, userId: string, number: number, limit: number): Promise<Change[]> {
  const takes = await db<Row[]>`${rowsOf(db, userId)} AND number > ${number} ORDER BY number LIMIT ${limit}`
  const deleted = await db<{ number: number; id: string }[]>`
    SELECT number, id FROM deleted_recordings WHERE user_id = ${userId} AND number > ${number}
    ORDER BY number LIMIT ${limit}`
  return [
    ...takes.map((row): Change => ({ number: row.number, kind: "take", take: unlockRow(row) })),
    ...deleted.map((row): Change => ({ kind: "deletedTake", ...row })),
  ]
}

export class Recordings {
  constructor(
    private readonly sql: Sql,
    private readonly blobs: Blobs,
    private readonly retryDelaysMs: readonly number[],
    private readonly log: Log,
  ) {}

  /** Saving a take that is already saved changes nothing. */
  async save(take: FinishedTake): Promise<void> {
    if (await this.has(take.userId, take.id)) return
    const startedAt = performance.now()
    await this.add(take.userId, take.id, await sealTake(take))
    this.log("recording_saved", { recordingId: take.id, ms: Math.round(performance.now() - startedAt) })
  }

  has(userId: string, id: string): Promise<boolean> {
    return isKnown(this.sql, userId, id)
  }

  /** False when it is there or was, or its owner is gone. */
  async add(userId: string, id: string, { about, audio }: SealedRecording): Promise<boolean> {
    if (await this.has(userId, id)) return false
    const seconds = about.durationMs / 1_000
    if (audio.length > AUDIO_BYTES + seconds * AUDIO_BYTES_PER_SECOND) {
      throw new HttpError(413, "audio_too_large", "That is more audio than the recording can have")
    }
    checkPayload(about.payload, about.durationMs)
    const blob = audioKey(userId, id)
    const content: Content = { ...about, audioBytes: audio.length }
    return this.retry("recording_save", async () => {
      await this.blobs.put(blob, audio)
      const added = await this.sql.begin(async (tx) => {
        const owned = await lockUser(tx, userId)
        if (await findRow(tx, userId, id)) return false
        // Either may have gone meanwhile.
        if (!owned || (await isKnown(tx, userId, id))) {
          await tx`INSERT INTO abandoned_blobs (key) VALUES (${blob}) ON CONFLICT DO NOTHING`
          return false
        }
        const number = await nextNumber(tx, userId)
        const key = await createKey(tx, keyId(userId, id), userId)
        await tx`
          INSERT INTO recordings (user_id, id, place, number, audio_key, content)
          VALUES (${userId}, ${id}, ${number}, ${number}, ${blob}, ${lockContent(key, content)})`
        return true
      })
      if (!added) await this.sweep()
      return added
    })
  }

  /** The newest first. */
  async list(userId: string, before: number | null, limit: number): Promise<RecordingPage> {
    const rows = await this.sql<Row[]>`
      ${rowsOf(this.sql, userId)} AND place < ${before ?? Number.MAX_SAFE_INTEGER}
      ORDER BY place DESC LIMIT ${limit + 1}`
    const page = rows.slice(0, limit)
    return { recordings: page.map(unlockRow), next: rows.length > limit ? String(page.at(-1)!.place) : null }
  }

  async find(userId: string, id: string): Promise<RecordingSummary | null> {
    const row = await findRow(this.sql, userId, id)
    return row ? unlockRow(row) : null
  }

  /** False when there is no such recording. */
  replacePayload(userId: string, id: string, next: NewPayload): Promise<boolean> {
    return this.sql.begin(async (tx) => {
      await lockUser(tx, userId)
      const row = await findRow(tx, userId, id)
      if (!row) return false
      const { id: _, place: __, number: ___, ...content } = unlockRow(row)
      checkPayload(next.payload, content.durationMs)
      await tx`
        UPDATE recordings
        SET content = ${lockContent(row.key, { ...content, ...next })}, number = ${await nextNumber(tx, userId)}
        WHERE user_id = ${userId} AND id = ${id}`
      return true
    })
  }

  /** The sealed Ogg Opus file. */
  async audio(userId: string, id: string): Promise<Uint8Array<ArrayBuffer> | null> {
    const [row] = await this.sql<{ audio_key: string }[]>`
      SELECT audio_key FROM recordings WHERE user_id = ${userId} AND id = ${id}`
    return row ? this.blobs.get(row.audio_key) : null
  }

  async remove(userId: string, id: string): Promise<void> {
    await this.retry("recording_remove", async () => {
      await this.blobs.delete(audioKey(userId, id))
      await this.sql.begin(async (tx) => {
        await lockUser(tx, userId)
        const { count } = await tx`DELETE FROM recordings WHERE user_id = ${userId} AND id = ${id}`
        if (!count) return
        await destroyKey(tx, keyId(userId, id))
        await tx`
          INSERT INTO deleted_recordings (user_id, id, number)
          VALUES (${userId}, ${id}, ${await nextNumber(tx, userId)})`
      })
    })
  }

  /** Removes the audio of deleted accounts. What fails is tried again the next time. */
  async sweep(): Promise<void> {
    const failed = (error: unknown) => this.log("sweep_failed", describeError(error))
    const keys = await this.sql<{ key: string }[]>`SELECT key FROM abandoned_blobs`.catch(failed)
    for (const { key } of keys ?? []) {
      await this.blobs
        .delete(key)
        .then(() => this.sql`DELETE FROM abandoned_blobs WHERE key = ${key}`)
        .catch(failed)
    }
  }

  private async retry<T>(name: string, attempt: () => Promise<T>): Promise<T> {
    for (const delay of this.retryDelaysMs) {
      try {
        return await attempt()
      } catch (error) {
        this.log(`${name}_retry`, describeError(error))
        await Bun.sleep(delay)
      }
    }
    return attempt()
  }
}

function checkPayload(payload: string, durationMs: number): void {
  if (fromBase64(payload).length > PAYLOAD_BYTES + (durationMs / 60_000) * PAYLOAD_BYTES_PER_MINUTE) {
    throw new HttpError(413, "payload_too_large", "That is more text than the recording can have")
  }
}

/** Only its owner can open it from here on. */
export async function sealTake({
  userId,
  id,
  publicKey,
  createdAt,
  pcm,
  models,
  payload,
}: FinishedTake): Promise<SealedRecording> {
  const text = new TextEncoder().encode(JSON.stringify(payload))
  const sealedPayload = await seal(publicKey, text, recordingAad(userId, id, "payload"))
  return {
    about: {
      createdAt,
      durationMs: Math.round(pcm.length / BYTES_PER_MS),
      ...models,
      payload: toBase64(sealedPayload),
    },
    audio: await seal(publicKey, await encodeOpus(pcm), recordingAad(userId, id, "audio")),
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
