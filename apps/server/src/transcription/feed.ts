import { BYTES_PER_MS, FRAME_MS } from "@sooth/protocol"
import type { PcmBuffer } from "../pcm"
import type { Timing } from "../timing"
import type { Upstream } from "./index"
import type { Session, SpokenWord } from "./session"

const CHUNK_BYTES = FRAME_MS * BYTES_PER_MS
const BYTES_PER_SAMPLE = 2
/** Lets a frame that arrives a little early through, without letting a backlog exceed the provider's speed. */
const FEED_AHEAD_MS = 200
/** How much real time a provider's answer may take, for finals that don't say what they cover. */
const UNKNOWN_LAG_MS = 1_000

const nameVoice = (session: number, voice: string) => `${session}:${voice}`
export const sessionOf = (voice: string) => voice.split(":")[0]!

/** What is said about words counts for the whole take: their times, and the names of voices. */
export interface FeedEvents {
  partial(text: string, words?: SpokenWord[]): void
  final(text: string, words?: SpokenWord[], language?: string): void
  sameVoice(from: string, to: string): void
  /** As for a session. */
  expected(text: string): void
  /** Everything up to `finishAt` has been transcribed. */
  done(): void
  unavailable(): void
}

/**
 * Feeds a take's audio to one provider session at a time. A session that failed or got old is dropped, and the next one
 * starts exactly where the audio covered by finals ends.
 */
export class Feed {
  /** The next byte to send. */
  private sent = 0
  /** Where the audio covered by finals ends. */
  private covered = 0
  private end: number | null = null
  private partial: { text: string; words?: SpokenWord[] } = { text: "" }
  private session: Session | null = null
  private sessions = 0
  private open = false
  private flushing = false
  private closed = false
  private failures = 0
  /** How much audio there was when the last session failed. */
  private lengthAtFailure = -1
  /** When the provider will have worked through what it was sent, at its top speed. */
  private paidUntil = 0
  private timer: Timer | null = null

  constructor(
    private readonly audio: PcmBuffer,
    private readonly upstream: Upstream,
    private readonly timing: Timing,
    private readonly events: FeedEvents,
  ) {
    this.pump()
  }

  finishAt(end: number): void {
    this.end = end
    if (end === 0) this.complete()
    else this.pump()
  }

  close(): void {
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
    this.session?.close()
    this.session = null
  }

  /** Sends what is ready. Call it whenever there is more audio. */
  pump(): void {
    if (this.closed || this.timer) return
    if (!this.session) {
      // Without new audio another session would only time out too, for example while the client is away.
      if (this.end !== null || this.audio.length > this.lengthAtFailure) this.connect()
      return
    }
    if (!this.open || this.flushing) return
    const available = this.end ?? this.audio.length
    while (this.sent < available) {
      const next = Math.min(this.sent + CHUNK_BYTES, available)
      if (next - this.sent < CHUNK_BYTES && this.end === null) break
      const now = performance.now()
      const waitMs = this.paidUntil - now - (this.upstream.aheadMs ?? FEED_AHEAD_MS)
      if (waitMs > 0) return this.pumpAfter(waitMs)
      const chunk = new Uint8Array(CHUNK_BYTES)
      chunk.set(this.audio.view(this.sent, next))
      this.session.push(chunk)
      this.paidUntil = Math.max(this.paidUntil, now) + FRAME_MS / this.upstream.maxSpeed
      this.sent = next
    }
    if (this.end !== null) {
      this.flushing = true
      this.session.flush()
    } else {
      this.session.caughtUp?.()
    }
  }

  private pumpAfter(ms: number): void {
    this.timer = setTimeout(() => {
      this.timer = null
      this.pump()
    }, ms)
  }

  /** Starts a session at `covered`, in place of the one there may be. */
  private connect(): void {
    this.session?.close()
    const start = this.covered
    this.sent = start
    this.paidUntil = 0
    this.open = false
    this.flushing = false
    const session = ++this.sessions
    const startMs = start / BYTES_PER_MS
    const nameOf = (voice: string) => nameVoice(session, voice)
    const inTake = (words?: SpokenWord[]) =>
      words?.map((word) => ({
        text: word.text,
        startMs: word.startMs === undefined ? undefined : startMs + word.startMs,
        endMs: word.endMs === undefined ? undefined : startMs + word.endMs,
        voice: word.voice === undefined ? undefined : nameOf(word.voice),
      }))
    this.session = this.upstream.connect({
      opened: () => {
        this.open = true
        this.pump()
      },
      partial: (text, words) => this.show(text, inTake(words)),
      final: (text, endMs, words, language) =>
        this.settle(text, endMs === undefined ? undefined : start + toBytes(endMs), inTake(words), language),
      sameVoice: (from, to) => this.events.sameVoice(nameOf(from), nameOf(to)),
      expected: (text) => this.events.expected(text),
      failed: () => this.retry(),
      ended: () => this.complete(),
    })
  }

  private show(text: string, words?: SpokenWord[]): void {
    this.partial = { text, words }
    this.events.partial(text, words)
  }

  private settle(text: string, end?: number, words?: SpokenWord[], language?: string): void {
    // Repeating a word is better than losing one.
    const covered = end ?? this.sent - toBytes(UNKNOWN_LAG_MS * this.upstream.maxSpeed)
    if (covered > this.covered) {
      // The last chunk is filled up with silence, so a final can cover more than there is.
      this.covered = Math.min(covered, this.sent)
      this.failures = 0
    }
    if (text) {
      this.partial = { text: "" }
      this.events.final(text, words, language)
    } else {
      this.show("")
    }
    if (!this.flushing && this.session!.ageMs >= this.timing.rotateMs) this.connect()
  }

  private retry(): void {
    this.session = null
    this.lengthAtFailure = this.audio.length
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const delay = this.timing.reopenDelaysMs[this.failures++]
    if (delay === undefined) {
      this.closed = true
      this.events.unavailable()
      return
    }
    this.pumpAfter(delay)
  }

  private complete(): void {
    // Words the provider heard but never settled are still the user's words.
    const { text, words } = this.partial
    if (text) this.events.final(text, words)
    this.close()
    this.events.done()
  }
}

const toBytes = (ms: number) => Math.round((ms * BYTES_PER_MS) / BYTES_PER_SAMPLE) * BYTES_PER_SAMPLE
