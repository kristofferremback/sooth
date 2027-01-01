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
import { nextNumber, type Publish } from "./changes"
import type { Store } from "./db"
import { HttpError } from "./http"
import { describeError, type Log } from "./log"
import { findUser } from "./users"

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
}
const COLUMNS = "id, place, number, content"
/** What a row has locked. The payload in it is also sealed to a key that the server doesn't have. */
type Content = Omit<RecordingSummary, "id" | "place" | "number">

const keyId = (userId: string, id: string) => `${userId}/${id}`
const audioKey = (userId: string, id: string) => `${userId}/${id}.opus.sealed`

export class Recordings {
  constructor(
    private readonly store: Store,
    private readonly blobs: Blobs,
    private readonly retryDelaysMs: readonly number[],
    private readonly publish: Publish,
    private readonly log: Log,
  ) {}

  /** Saving a take that is already saved changes nothing. */
  async save(take: FinishedTake): Promise<void> {
    if (this.find(take.userId, take.id)) return
    const startedAt = performance.now()
    await this.add(take.userId, take.id, await sealTake(take))
    this.log("recording_saved", { recordingId: take.id, ms: Math.round(performance.now() - startedAt) })
  }

  /** Whether it is there, or was. */
  has(userId: string, id: string): boolean {
    const deleted = this.store.db.query("SELECT 1 FROM deleted_recordings WHERE user_id = ? AND id = ?")
    return this.find(userId, id) !== null || deleted.get(userId, id) !== null
  }

  /** False when it is there or was, or its owner is gone. */
  async add(userId: string, id: string, { about, audio }: SealedRecording): Promise<boolean> {
    if (this.has(userId, id)) return false
    const seconds = about.durationMs / 1_000
    if (audio.length > AUDIO_BYTES + seconds * AUDIO_BYTES_PER_SECOND) {
      throw new HttpError(413, "audio_too_large", "That is more audio than the recording can have")
    }
    checkPayload(about.payload, about.durationMs)
    const key = audioKey(userId, id)
    const content: Content = { ...about, audioBytes: audio.length }
    const added = await this.retry("recording_save", async () => {
      await this.blobs.put(key, audio)
      return this.store.db.transaction(() => {
        if (this.find(userId, id)) return false
        // Either may have gone meanwhile.
        if (this.has(userId, id) || !findUser(this.store, userId)) {
          this.store.db.query("INSERT OR IGNORE INTO abandoned_blobs (key) VALUES (?)").run(key)
          return false
        }
        const number = nextNumber(this.store.db, userId)
        this.store.keys.create(keyId(userId, id))
        this.store.db
          .query(`INSERT INTO recordings (user_id, id, place, number, audio_key, content) VALUES (?, ?, ?3, ?3, ?, ?)`)
          .run(userId, id, number, key, this.lock(userId, id, content))
        return true
      })()
    })
    if (added) this.publishTake(userId, id)
    return added
  }

  /** The newest first. */
  list(userId: string, before: number | null, limit: number): RecordingPage {
    const rows = this.store.db
      .query<Row, [string, number, number]>(
        `SELECT ${COLUMNS} FROM recordings WHERE user_id = ? AND place < ? ORDER BY place DESC LIMIT ?`,
      )
      .all(userId, before ?? Number.MAX_SAFE_INTEGER, limit + 1)
    const page = rows.slice(0, limit)
    return {
      recordings: page.map((row) => this.unlock(userId, row)),
      next: rows.length > limit ? String(page.at(-1)!.place) : null,
    }
  }

  find(userId: string, id: string): RecordingSummary | null {
    const row = this.store.db
      .query<Row, [string, string]>(`SELECT ${COLUMNS} FROM recordings WHERE user_id = ? AND id = ?`)
      .get(userId, id)
    return row && this.unlock(userId, row)
  }

  private lock(userId: string, id: string, content: Content): Uint8Array {
    return this.store.keys.lock(keyId(userId, id), Buffer.from(JSON.stringify(content)))
  }

  private unlock(userId: string, { id, place, number, content }: Row): RecordingSummary {
    const json = this.store.keys.unlock(keyId(userId, id), content).toString()
    return { id, place, number, ...(JSON.parse(json) as Content) }
  }

  /** False when there is no such recording. */
  replacePayload(userId: string, id: string, next: NewPayload): boolean {
    const found = this.store.db.transaction(() => {
      const take = this.find(userId, id)
      if (!take) return false
      checkPayload(next.payload, take.durationMs)
      const { id: _, place: __, number: ___, ...content } = take
      this.store.db
        .query("UPDATE recordings SET content = ?, number = ? WHERE user_id = ? AND id = ?")
        .run(this.lock(userId, id, { ...content, ...next }), nextNumber(this.store.db, userId), userId, id)
      return true
    })()
    if (found) this.publishTake(userId, id)
    return found
  }

  /** In the order they changed. */
  after(userId: string, number: number, limit: number): Change[] {
    const takes = this.store.db
      .query<Row, [string, number, number]>(
        `SELECT ${COLUMNS} FROM recordings WHERE user_id = ? AND number > ? ORDER BY number LIMIT ?`,
      )
      .all(userId, number, limit)
      .map((row): Change => ({ number: row.number, kind: "take", take: this.unlock(userId, row) }))
    const deleted = this.store.db
      .query<{ number: number; id: string }, [string, number, number]>(
        "SELECT number, id FROM deleted_recordings WHERE user_id = ? AND number > ? ORDER BY number LIMIT ?",
      )
      .all(userId, number, limit)
      .map((row): Change => ({ kind: "deletedTake", ...row }))
    return [...takes, ...deleted]
  }

  private publishTake(userId: string, id: string): void {
    const take = this.find(userId, id)
    if (take) this.publish(userId, { number: take.number, kind: "take", take })
  }

  /** The sealed Ogg Opus file. */
  async audio(userId: string, id: string): Promise<Uint8Array<ArrayBuffer> | null> {
    const row = this.store.db
      .query<{ audio_key: string }, [string, string]>("SELECT audio_key FROM recordings WHERE user_id = ? AND id = ?")
      .get(userId, id)
    return row && this.blobs.get(row.audio_key)
  }

  async remove(userId: string, id: string): Promise<void> {
    const number = await this.retry("recording_remove", async () => {
      await this.blobs.delete(audioKey(userId, id))
      return this.store.db.transaction(() => {
        const { changes } = this.store.db.query("DELETE FROM recordings WHERE user_id = ? AND id = ?").run(userId, id)
        if (!changes) return null
        const number = nextNumber(this.store.db, userId)
        this.store.db
          .query("INSERT OR REPLACE INTO deleted_recordings (user_id, id, number) VALUES (?, ?, ?)")
          .run(userId, id, number)
        this.store.keys.destroy(keyId(userId, id))
        return number
      })()
    })
    if (number !== null) this.publish(userId, { number, kind: "deletedTake", id })
  }

  /** Removes the audio of deleted accounts. What fails is tried again the next time. */
  async sweep(): Promise<void> {
    const keys = this.store.db.query<{ key: string }, []>("SELECT key FROM abandoned_blobs").all()
    for (const { key } of keys) {
      try {
        await this.blobs.delete(key)
        this.store.db.query("DELETE FROM abandoned_blobs WHERE key = ?").run(key)
      } catch (error) {
        this.log("sweep_failed", describeError(error))
      }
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
