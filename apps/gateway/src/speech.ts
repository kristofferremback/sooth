import { BYTES_PER_MS, SAMPLE_RATE } from "@sooth/protocol"
import { describeError, type Log } from "@sooth/server/log"
import { PcmBuffer } from "@sooth/server/pcm"
import type { FindUpstream } from "@sooth/server/transcription/index"
import { selectTerms, type Session, type SessionEvents } from "@sooth/server/transcription/session"

/** A model that hears whole recordings, behind `POST {url}/audio/transcriptions` as OpenAI has it. */
export interface Speech {
  url: string
  model: string
  apiKey: string
}

const LEVEL_MS = 20
const LEVEL_BYTES = LEVEL_MS * BYTES_PER_MS
const levels = (ms: number) => ms / LEVEL_MS

/** Louder than the quietest that it has been lately, by this much, is someone talking. */
const LOUDER = 2.5
const MIN_LOUD = 80
const MAX_QUIET = 500
const QUIET_WITHIN = levels(10_000)
/** Less than this is a click. */
const MIN_SPEECH = levels(60)

const PAUSE = levels(700)
/** The start of a word is quieter than the word. */
const KEEP_BEFORE = levels(300)
const KEEP_AFTER = levels(100)
/** Whisper hears 30 seconds at a time. */
const MAX_PIECE = levels(25_000)
const CUT_WITHIN = levels(8_000)
const CUT = levels(200)
/** How often to hear again what is still being said. */
const LIVE_EVERY_MS = 500
const HEAR_MAX_MS = 120_000

/** Whisper has room for 224 tokens. */
const TERM_LIMITS = { maxTerms: 60, maxLength: 60, maxTotal: 400 }

/** Hears live with a model that can't: what was said since the last pause, over and over, until the next pause. */
export function createSpeech(speech: Speech, log: Log): FindUpstream {
  return (_, { terms }) => ({
    // It gets everything at once, and is done when it is done.
    maxSpeed: 1_000,
    tellsVoicesApart: false,
    connect: (events) => new PieceSession((pcm, signal) => transcribe(speech, pcm, terms, signal), events, log),
  })
}

/** `pcm` starts wherever a pause ended. */
interface Piece {
  startMs: number
  pcm: PcmBuffer
  levels: number[]
  /** Just after the last level that was someone talking. Null while nobody has. */
  spokenTo: number | null
  closed: boolean
  /** What was heard in the first so many of its levels. */
  heard: { count: number; text: string }
  /** How many of them are being heard, and what stops that. */
  hearing: { count: number; abort: AbortController } | null
}

const newPiece = (startMs: number): Piece => ({
  startMs,
  pcm: new PcmBuffer(4 * 1024),
  levels: [],
  spokenTo: null,
  closed: false,
  heard: { count: 0, text: "" },
  hearing: null,
})
/** Whether the first `count` levels have all that was said in it so far. */
const hasAll = ({ spokenTo, levels }: Piece, count: number) =>
  spokenTo === null || count >= Math.min(spokenTo + KEEP_AFTER, levels.length)
const endOf = (piece: Piece) => piece.startMs + piece.levels.length * LEVEL_MS

class PieceSession implements Session {
  /** It never gets too old. */
  readonly ageMs = 0
  private readonly pieces: Piece[] = [newPiece(0)]
  private recent: number[] = []
  private nextLiveAt = 0
  private readonly closing = new AbortController()
  private more = Promise.withResolvers<void>()

  constructor(
    private readonly hear: (pcm: Uint8Array, signal: AbortSignal) => Promise<string>,
    private readonly events: SessionEvents,
    private readonly log: Log,
  ) {
    void this.run()
  }

  push(audio: Uint8Array): void {
    const piece = this.pieces.at(-1)!
    piece.pcm.append(audio)
    for (let at = 0; at < audio.length; at += LEVEL_BYTES) {
      const level = loudness(audio.subarray(at, at + LEVEL_BYTES))
      piece.levels.push(level)
      this.recent.push(level)
    }
    this.recent = this.recent.slice(-QUIET_WITHIN)
    this.listen(piece)
    this.cut(piece)
    if (piece.closed) this.stopHearingAnythingElse(piece)
    this.more.resolve()
  }

  flush(): void {
    const piece = this.pieces.at(-1)!
    piece.closed = true
    this.stopHearingAnythingElse(piece)
    this.more.resolve()
  }

  close(): void {
    this.closing.abort()
    this.more.resolve()
  }

  private listen(piece: Piece): void {
    const loud = Math.max(MIN_LOUD, LOUDER * Math.min(MAX_QUIET, ...this.recent))
    if (piece.levels.filter((level) => level > loud).length < MIN_SPEECH) return
    // What was speech stays that when it gets loud around it.
    piece.spokenTo = Math.max(piece.spokenTo ?? 0, piece.levels.findLastIndex((level) => level > loud) + 1)
  }

  private cut(piece: Piece): void {
    const { length } = piece.levels
    if (piece.spokenTo === null) {
      if (length > KEEP_BEFORE) this.pieces[this.pieces.length - 1] = this.split(piece, length - KEEP_BEFORE)
    } else if (length - piece.spokenTo >= PAUSE) {
      piece.closed = true
      this.pieces.push(newPiece(endOf(piece)))
    } else if (length >= MAX_PIECE) {
      this.pieces.push(this.split(piece, quietestAt(piece.levels)))
      piece.closed = true
    }
  }

  /** Shortens it to the first `count` levels, and gives the rest. */
  private split(piece: Piece, count: number): Piece {
    const rest = newPiece(piece.startMs + count * LEVEL_MS)
    rest.pcm.append(piece.pcm.view(count * LEVEL_BYTES))
    rest.levels = piece.levels.splice(count)
    const kept = piece.pcm.view(0, count * LEVEL_BYTES)
    piece.pcm = new PcmBuffer(kept.length)
    piece.pcm.append(kept)
    // It may have been heard further than it goes now.
    if (piece.heard.count > count) piece.heard = { count: 0, text: "" }
    piece.spokenTo &&= Math.min(piece.spokenTo, count)
    this.listen(rest)
    return rest
  }

  /** One request at a time: what this talks to may be a laptop. */
  private async run(): Promise<void> {
    await Promise.resolve()
    this.events.opened()
    try {
      while (!this.closing.signal.aborted) {
        const piece = this.pieces[0]
        if (!piece) {
          this.close()
          return this.events.ended()
        }
        const { closed, heard } = piece
        const isHeard = hasAll(piece, heard.count)
        if (closed && isHeard) {
          this.pieces.shift()
          this.events.final(heard.text, endOf(piece))
        } else if (closed || (!isHeard && performance.now() >= this.nextLiveAt)) {
          await this.hearSoFar(piece)
        } else {
          await this.more.promise
          this.more = Promise.withResolvers()
        }
      }
    } catch (error) {
      if (this.closing.signal.aborted) return
      const fields = error instanceof SpeechError ? { code: error.code } : describeError(error)
      this.log("speech_failed", fields)
      this.close()
      this.events.failed()
    }
  }

  /** Someone waits for exactly this piece now, and it has to be heard again if this is less of it, or more. */
  private stopHearingAnythingElse(piece: Piece): void {
    const { hearing } = piece
    if (hearing && (hearing.count > piece.levels.length || !hasAll(piece, hearing.count))) hearing.abort.abort()
  }

  private async hearSoFar(piece: Piece): Promise<void> {
    this.nextLiveAt = performance.now() + LIVE_EVERY_MS
    const { length: count } = piece.levels
    const abort = new AbortController()
    piece.hearing = { count, abort }
    let text: string
    try {
      text = await this.hear(piece.pcm.view().slice(), AbortSignal.any([this.closing.signal, abort.signal]))
    } catch (error) {
      if (abort.signal.aborted) return
      throw error
    } finally {
      piece.hearing = null
    }
    if (this.closing.signal.aborted) return
    // It was cut in the meantime, before where this ends.
    if (count > piece.levels.length) return
    piece.heard = { count, text }
    if (!piece.closed) this.events.partial(text)
  }
}

/** In the middle of the quietest moment near the end. */
function quietestAt(levels: number[]): number {
  let best = levels.length - CUT_WITHIN
  let lowest = Infinity
  for (let at = best; at + CUT <= levels.length; at++) {
    const sum = levels.slice(at, at + CUT).reduce((total, level) => total + level)
    if (sum < lowest) [best, lowest] = [at, sum]
  }
  return best + CUT / 2
}

/** The root mean square of its samples. */
function loudness(pcm: Uint8Array): number {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  let sum = 0
  for (let at = 0; at + 1 < pcm.length; at += 2) sum += view.getInt16(at, true) ** 2
  return Math.sqrt(sum / (pcm.length / 2))
}

class SpeechError extends Error {
  constructor(readonly code: string | number) {
    super(`The speech model answered ${code}`)
  }
}

export async function transcribe(
  { url, model, apiKey }: Speech,
  pcm: Uint8Array,
  terms: readonly string[],
  signal: AbortSignal,
): Promise<string> {
  const form = new FormData()
  form.set("file", new Blob([wavHeader(pcm.length), pcm as Uint8Array<ArrayBuffer>], { type: "audio/wav" }), "said.wav")
  form.set("model", model)
  form.set("response_format", "json")
  form.set("temperature", "0")
  const known = selectTerms(terms, TERM_LIMITS)
  if (known.length) form.set("prompt", `${known.join(", ")}.`)
  const res = await fetch(`${url}/audio/transcriptions`, {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.any([signal, AbortSignal.timeout(HEAR_MAX_MS)]),
  })
  if (!res.ok) throw new SpeechError(res.status)
  const { text } = (await res.json().catch(() => ({}))) as { text?: unknown }
  if (typeof text !== "string") throw new SpeechError("unreadable")
  // Whisper says so when there was nothing: "[BLANK_AUDIO]", "(wind blowing)".
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(\[[^\]]*\]|\([^)]*\))$/, "")
}

function wavHeader(length: number): ArrayBuffer {
  const header = new DataView(new ArrayBuffer(44))
  const write = (at: number, text: string) => [...text].forEach((c, i) => header.setUint8(at + i, c.charCodeAt(0)))
  write(0, "RIFF")
  header.setUint32(4, 36 + length, true)
  write(8, "WAVEfmt ")
  header.setUint32(16, 16, true)
  header.setUint16(20, 1, true)
  header.setUint16(22, 1, true)
  header.setUint32(24, SAMPLE_RATE, true)
  header.setUint32(28, SAMPLE_RATE * 2, true)
  header.setUint16(32, 2, true)
  header.setUint16(34, 16, true)
  write(36, "data")
  header.setUint32(40, length, true)
  return header.buffer
}
