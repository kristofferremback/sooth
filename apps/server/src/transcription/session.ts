import { BYTES_PER_MS } from "@sooth/protocol"
import type { Log } from "../log"
import type { Timing } from "../timing"

/** Adapted from Threa's realtime-session.ts (MIT). */
const SLOWEST_PROVIDER_SPEED = 1.25

/** With the space before it. The times are counted from the start of the session. */
export interface SpokenWord {
  text: string
  startMs?: number
  endMs?: number
  /** Whose it is. The name means something within one session only, and is left out when the provider can't tell. */
  voice?: string
}

/** What was said. `words` are there when the provider was asked to tell voices apart. */
interface Heard {
  partial(text: string, words?: SpokenWord[]): void
  /**
   * `endMs` is where the audio that the text covers ends, counted from the start of the session. It is left out when the
   * provider didn't say. `language` is the code of the one that most of it is in, as the provider writes it.
   */
  final(text: string, endMs?: number, words?: SpokenWord[], language?: string): void
  /** All words by `from`, also earlier ones, are by `to`. */
  sameVoice(from: string, to: string): void
}

/** What an adapter reports while it reads the provider's messages. */
export interface ProtocolEvents extends Heard {
  /** `code` is logged, so it must be the provider's error type and never its message. */
  failed(code: string | number): void
  streamEnded(): void
}

export interface RealtimeProtocol {
  readonly url: string
  readonly headers: Record<string, string>
  readonly openingMessage?: string
  readonly flushMessages: readonly string[]
  /** How much audio is in `flushMessages`. */
  readonly flushMs?: number
  /** The list price per hour of audio with these terms, as of December 2026. */
  readonly usdPerHour: number
  encodeAudio(audio: Uint8Array): string | Uint8Array
  handleMessage(message: unknown, events: ProtocolEvents): void
}

/** What someone speaks, as far as the model understands it. */
export interface SpokenLanguages {
  /** Their codes. English comes last: the models hear it anyway, and short words in another language only when it is first. */
  codes: readonly string[]
  /** They never speak another one. Otherwise another one should still be heard. */
  only: boolean
}

/**
 * For models that hear nothing but the languages they are given. With only one that was learned, they would never find
 * out that someone speaks another one too.
 */
export const restrictTo = ({ codes, only }: SpokenLanguages) => (only || codes.length > 1 ? codes : [])

export interface ProtocolOptions {
  url: string
  apiKey: string
  model: string
  /** Names and words to listen for, most important first. */
  terms: readonly string[]
  languages: SpokenLanguages
  /** Only for models that can, see `tellsVoicesApart` in the list of them. */
  tellVoicesApart: boolean
}

export interface Provider {
  readonly label: string
  readonly url: string
  /** How many times faster than real time the provider accepts audio. */
  readonly maxSpeed: number
  /** How much audio it accepts at once on top of that, when it's more than the feed always sends ahead. */
  readonly aheadMs?: number
  /** Where its models that aren't live hear a piece of audio. */
  readonly piecesUrl: string
  protocol(options: ProtocolOptions): RealtimeProtocol
  pieces(options: PiecesOptions): PieceModel
}

/** Times are in seconds, from the start of the audio. The texts are what was said when they are put together. */
export interface HeardPiece {
  words: { text: string; start?: number | null; end?: number | null }[]
  /** As in `Heard`. */
  language?: string
}

/** One that isn't live: it hears all of the audio at once. */
export interface PieceModel {
  hear(pcm: Uint8Array, signal: AbortSignal): Promise<HeardPiece>
  /** The list price, as of January 2027. */
  readonly usdPerHour: number
}
export interface PiecesOptions extends Omit<ProtocolOptions, "tellVoicesApart"> {
  log: Log
}

/** After `failed` or `ended` nothing more is reported. */
export interface SessionEvents extends Heard {
  opened(): void
  /** Someone went quiet, and this is the rest of what they said if they say nothing more. Otherwise it means nothing. */
  expected(text: string): void
  failed(): void
  ended(): void
}

export function selectTerms(
  terms: readonly string[],
  limits: { maxTerms: number; maxLength: number; maxTotal: number },
): string[] {
  const seen = new Set<string>()
  const selected: string[] = []
  let total = 0
  for (const term of terms) {
    const key = term.toLowerCase()
    if (seen.has(key) || term.length > limits.maxLength) continue
    if (selected.length === limits.maxTerms || total + term.length > limits.maxTotal) break
    seen.add(key)
    selected.push(term)
    total += term.length
  }
  return selected
}

/** Hears a stream of audio, from when it says that it is open. */
export interface Session {
  /** Since it opened, and 0 until then. */
  readonly ageMs: number
  push(audio: Uint8Array): void
  /** It has all the audio there is so far. */
  caughtUp?(): void
  /** That was all. `ended` follows when the last words are in, or `failed` when they don't come. */
  flush(): void
  close(): void
}

/** One connection to a provider. */
export class RealtimeSession implements Session {
  private readonly ws: WebSocket
  private readonly createdAt = performance.now()
  private openTimer: Timer | undefined
  private flushTimer: Timer | undefined
  private openedAt = 0
  private audioMs = 0
  private flushing = false
  private over = false

  constructor(
    private readonly name: string,
    private readonly protocol: RealtimeProtocol,
    private readonly events: SessionEvents,
    /** Called once, when it is over. */
    private readonly used: (audioMs: number, usdPerHour: number) => void,
    private readonly timing: Pick<Timing, "openTimeoutMs" | "flushWaitMs">,
    private readonly log: Log,
  ) {
    this.ws = new WebSocket(protocol.url, { headers: protocol.headers } as never)
    this.openTimer = setTimeout(() => this.fail("open_timeout"), timing.openTimeoutMs)
    this.ws.addEventListener("open", () => {
      if (this.over) return
      clearTimeout(this.openTimer)
      this.openedAt = performance.now()
      this.log("provider_opened", { provider: name, ms: Math.round(this.openedAt - this.createdAt) })
      if (protocol.openingMessage !== undefined) this.ws.send(protocol.openingMessage)
      events.opened()
    })
    this.ws.addEventListener("error", () => this.fail("socket_error"))
    this.ws.addEventListener("close", ({ code }) => {
      if (this.flushing && code === 1000) this.end("closed")
      else this.fail(`closed_${code}`)
    })
    this.ws.addEventListener("message", ({ data }) => this.receive(data))
  }

  get ageMs(): number {
    return this.openedAt ? performance.now() - this.openedAt : 0
  }

  push(audio: Uint8Array): void {
    this.audioMs += audio.length / BYTES_PER_MS
    this.ws.send(this.protocol.encodeAudio(audio))
  }

  flush(): void {
    this.flushing = true
    for (const message of this.protocol.flushMessages) this.ws.send(message)
    this.audioMs += this.protocol.flushMs ?? 0
    this.flushTimer = setTimeout(() => this.fail("flush_timeout"), this.timing.flushWaitMs + this.catchUpMs())
  }

  close(): void {
    if (this.over) return
    this.over = true
    if (this.audioMs) this.used(this.audioMs, this.protocol.usdPerHour)
    clearTimeout(this.openTimer)
    clearTimeout(this.flushTimer)
    this.ws.close()
  }

  private receive(data: unknown): void {
    if (this.over || typeof data !== "string") return
    let message: unknown
    try {
      message = JSON.parse(data)
    } catch {
      this.log("provider_message_unreadable", { provider: this.name })
      return
    }
    this.protocol.handleMessage(message, {
      partial: (...heard) => {
        if (!this.over) this.events.partial(...heard)
      },
      final: (...heard) => {
        if (!this.over) this.events.final(...heard)
      },
      sameVoice: (from, to) => {
        if (!this.over) this.events.sameVoice(from, to)
      },
      failed: (code) => this.fail(code),
      streamEnded: () => {
        if (this.flushing) this.end("stream_ended")
      },
    })
  }

  /** How far a provider at its slowest may still be behind the audio it was given. */
  private catchUpMs(): number {
    return Math.max(0, this.audioMs / SLOWEST_PROVIDER_SPEED - this.ageMs)
  }

  private end(reason: string): void {
    if (this.over) return
    this.log("provider_ended", { provider: this.name, reason, audioMs: Math.round(this.audioMs) })
    this.close()
    this.events.ended()
  }

  private fail(code: string | number): void {
    if (this.over) return
    this.log("provider_failed", { provider: this.name, code, audioMs: Math.round(this.audioMs) })
    this.close()
    this.events.failed()
  }
}
