import { BYTES_PER_MS, FRAME_MS } from "@sooth/protocol"
import type { PcmBuffer } from "../pcm"
import type { Timing } from "../timing"
import type { Upstream } from "./index"
import type { RealtimeSession } from "./session"

const CHUNK_BYTES = FRAME_MS * BYTES_PER_MS
const REWIND_BYTES = 500 * BYTES_PER_MS
/** Lets a frame that arrives a little early through, without letting a backlog exceed the provider's speed. */
const FEED_AHEAD_MS = 200

export interface StretchEvents {
  /** There are new finals, another partial, or the stretch is done. */
  changed(stretch: Stretch, isFinal: boolean): void
  unavailable(): void
}

/**
 * A stretch of a take, from `start` until `finishAt`, transcribed by one provider session at a time.
 * It feeds the audio, and replaces a failed session with one that starts just before the last final.
 */
export class Stretch {
  readonly finals: string[] = []
  partial = ""
  done = false
  /** The next byte to send. */
  sent: number
  end: number | null = null
  private session: RealtimeSession | null = null
  private open = false
  private flushing = false
  private closed = false
  private resumeFrom: number
  private failures = 0
  /** How much audio there was when the last session failed. */
  private lengthAtFailure = -1
  /** When the provider will have worked through what it was sent, at its top speed. */
  private paidUntil = 0
  private timer: Timer | null = null

  constructor(
    private readonly start: number,
    private readonly audio: PcmBuffer,
    private readonly upstream: Upstream,
    private readonly timing: Timing,
    private readonly events: StretchEvents,
  ) {
    this.sent = start
    this.resumeFrom = start
    this.pump()
  }

  get rotationDue(): boolean {
    const { session, flushing, timing } = this
    return session !== null && !flushing && this.sent !== this.end && session.ageMs >= timing.rotateMs
  }

  finishAt(end: number): void {
    this.end = end
    if (end === this.start) this.complete()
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
      if (next - this.sent < CHUNK_BYTES && this.end === null) return
      const now = performance.now()
      const waitMs = this.paidUntil - now - FEED_AHEAD_MS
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
    }
  }

  private pumpAfter(ms: number): void {
    this.timer = setTimeout(() => {
      this.timer = null
      this.pump()
    }, ms)
  }

  private connect(): void {
    this.sent = this.resumeFrom
    this.paidUntil = 0
    this.open = false
    this.flushing = false
    this.session = this.upstream.connect({
      opened: () => {
        this.open = true
        this.pump()
      },
      delta: (text, isFinal) => this.receive(text, isFinal),
      failed: () => this.retry(),
      ended: () => this.complete(),
    })
  }

  private receive(text: string, isFinal: boolean): void {
    if (isFinal) {
      this.partial = ""
      if (text) this.finals.push(text)
      this.failures = 0
      this.resumeFrom = Math.max(this.start, this.sent - REWIND_BYTES)
    } else {
      this.partial = text
    }
    this.events.changed(this, isFinal)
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
    if (this.partial) this.finals.push(this.partial)
    this.partial = ""
    this.done = true
    this.close()
    this.events.changed(this, true)
  }
}
