import { BYTES_PER_MS } from "@sooth/protocol"
import { describeError, type Log } from "../log"
import { loudness } from "../pcm"
import type { Timing } from "../timing"
import type { HeardPiece, PieceModel, Session, SessionEvents } from "./session"

const LEVEL_MS = 20
const LEVEL_BYTES = LEVEL_MS * BYTES_PER_MS
const levels = (ms: number) => ms / LEVEL_MS

/** A shorter piece isn't heard as well, and a longer one takes longer. */
const MIN_PIECE = levels(25_000)
const MAX_PIECE = levels(60_000)
const PAUSE = levels(600)
/** Of how loud someone is when they talk. */
const QUIET = 0.08
/** What is heard on both sides of a piece, so that a sentence goes on across the cut. */
const AROUND_BYTES = 3_000 * BYTES_PER_MS
const AT_ONCE = 6

/** After a pause as short as this, everything so far is heard already, in case they are done. */
const DONE_PAUSE = levels(400)
/** What is louder than the pause by this much is someone who goes on, unless it is as short as the tap on the button. */
const LOUDER = 3
const CLICK = levels(80)
/** The tap comes at most this long before the end. */
const TAP_BYTES = 300 * BYTES_PER_MS

interface Piece {
  from: number
  to: number
  heard: { text: string; language?: string } | null
}

/** One request to the model, for the audio from `start` to `end`. */
interface Hearing {
  start: number
  end: number
  answer: Promise<HeardPiece>
}

/** What was heard in a pause, in case nothing more is said. It is all there is while only the pause goes on. */
interface Ahead extends Hearing {
  /** Where the piece starts that it has the rest of. */
  from: number
  /** Louder levels than this may be someone who goes on. */
  quiet: number
  loud: number
  /** Where the first of them is. */
  loudAt: number
  text: string | null
  failed: boolean
}

/** Hears with a model that isn't live: in pieces while someone talks, so that only the last one is left when they stop. */
export class PieceSession implements Session {
  /** It never gets too old. */
  readonly ageMs = 0
  /** From `keptFrom` on, in chunks of the same size. */
  private audio: Uint8Array[] = []
  private keptFrom = 0
  private length = 0
  /** Of the piece that isn't cut yet, which starts at `from`. */
  private levels: number[] = []
  private from = 0
  private quiet: number | null = null
  /** Cut, but not sent yet. */
  private readonly waiting: Piece[] = []
  /** In their order, until they are reported. */
  private readonly pieces: Piece[] = []
  private hearing = 0
  private ahead: Ahead | null = null
  private flushed = false
  private sentMs = 0
  private readonly over = new AbortController()

  constructor(
    private readonly name: string,
    private readonly hear: PieceModel["hear"],
    private readonly events: SessionEvents,
    /** Called once, when it is over. Some of the audio is paid for more than once. */
    private readonly used: (audioMs: number, paidMs: number) => void,
    private readonly timing: Pick<Timing, "pieceWaitMs">,
    private readonly log: Log,
  ) {
    queueMicrotask(() => {
      if (!this.over.signal.aborted) events.opened()
    })
  }

  push(audio: Uint8Array): void {
    this.audio.push(audio)
    this.length += audio.length
    for (let at = 0; at < audio.length; at += LEVEL_BYTES) {
      const level = loudness(audio.subarray(at, at + LEVEL_BYTES))
      this.levels.push(level)
      if (this.ahead && level > this.ahead.quiet) {
        if (!this.ahead.loud++) this.ahead.loudAt = this.length - audio.length + at
        if (this.ahead.loud > CLICK) this.ahead = null
      }
      const count = this.cutAt()
      // What was heard ahead is then the whole piece.
      if (count) this.cut(this.ahead?.from === this.from ? this.ahead.end : this.from + count * LEVEL_BYTES)
    }
    this.sendReady()
  }

  /** Hears the rest already when they went quiet, as they may be done. */
  caughtUp(): void {
    const { levels } = this
    if (this.ahead || this.waiting.length || levels.length <= DONE_PAUSE) return
    const pause = mean(levels.slice(-DONE_PAUSE))
    const quiet = quietFor(levels)
    if (pause >= quiet) return
    const ahead: Ahead = {
      ...this.ask(this.from, this.length),
      from: this.from,
      quiet: Math.min(quiet, Math.max(pause * LOUDER, quiet / 4)),
      loud: 0,
      loudAt: Infinity,
      text: null,
      failed: false,
    }
    this.ahead = ahead
    ahead.answer.then(
      ({ words }) => {
        ahead.text = textOf(words, (ahead.from - ahead.start) / BYTES_PER_MS / 1_000, Infinity)
        this.expect()
      },
      // Whoever needs it asks again.
      (error) => {
        ahead.failed = true
        this.logFailure(error)
      },
    )
  }

  flush(): void {
    this.flushed = true
    const last = this.waiting.at(-1)
    // What was loud earlier than the tap may be a short word.
    if (this.ahead?.failed || (this.ahead && this.ahead.loudAt < this.length - TAP_BYTES)) this.ahead = null
    if (this.ahead && last) last.to = this.from = this.length
    // Otherwise everything that was said is in a piece already.
    else if (this.length > this.from && (this.ahead?.from ?? this.from) === this.from) this.cut(this.length)
    this.sendReady()
    this.report()
  }

  close(): void {
    if (this.over.signal.aborted) return
    this.over.abort()
    if (this.sentMs) this.used(this.length / BYTES_PER_MS, this.sentMs)
    this.audio = []
  }

  /** How many levels the piece should have, when it is time to cut it. */
  private cutAt(): number | null {
    const { levels } = this
    if (levels.length < MIN_PIECE) return null
    this.quiet ??= quietFor(levels)
    if (sumBefore(levels, levels.length) / PAUSE < this.quiet) return levels.length - PAUSE / 2
    return levels.length < MAX_PIECE ? null : quietestAfter(levels, MIN_PIECE / 2)
  }

  private cut(to: number): void {
    const piece = { from: this.from, to, heard: null }
    this.pieces.push(piece)
    this.waiting.push(piece)
    this.levels = this.levels.slice((to - this.from) / LEVEL_BYTES)
    this.from = to
    this.quiet = null
  }

  /** Those with all the audio there will be around them. */
  private sendReady(): void {
    while (this.waiting.length && this.hearing < AT_ONCE) {
      const piece = this.waiting[0]!
      if (!this.flushed && this.length < piece.to + AROUND_BYTES) return
      this.waiting.shift()
      void this.send(piece)
    }
  }

  private async send(piece: Piece): Promise<void> {
    const { ahead } = this
    const { start, answer } =
      ahead?.from === piece.from && !ahead.failed
        ? ahead
        : this.ask(piece.from, Math.min(this.length, piece.to + AROUND_BYTES))
    this.hearing++
    try {
      const { words, language } = await answer
      if (this.over.signal.aborted) return
      const [from, to] = [piece.from, piece.to].map((at) => (at - start) / BYTES_PER_MS / 1_000) as [number, number]
      const isLast = this.flushed && piece.to === this.length
      piece.heard = { text: textOf(words, from, isLast ? Infinity : to), language }
    } catch (error) {
      if (answer !== ahead?.answer) this.logFailure(error)
      return this.fail()
    }
    this.hearing--
    this.sendReady()
    this.report()
  }

  /** Has the model hear from a while before `from`, up to `end`. */
  private ask(from: number, end: number): Hearing {
    const start = Math.max(this.keptFrom, from - AROUND_BYTES)
    const pcm = this.take(start, end)
    const audioMs = pcm.length / BYTES_PER_MS
    this.sentMs += audioMs
    const startedAt = performance.now()
    const signal = AbortSignal.any([this.over.signal, AbortSignal.timeout(this.timing.pieceWaitMs)])
    const answer = this.hear(pcm, signal).then((heard) => {
      const ms = Math.round(performance.now() - startedAt)
      this.log("piece_heard", { provider: this.name, audioMs: Math.round(audioMs), ms })
      return heard
    })
    return { start, end, answer }
  }

  /** Says what was heard ahead, once all before it is final. */
  private expect(): void {
    const { ahead } = this
    if (!ahead?.text || this.flushed || this.over.signal.aborted) return
    if (this.pieces.some(({ from }) => from < ahead.from)) return
    this.events.expected(ahead.text)
    ahead.text = null
  }

  /** The kept audio from `start` to `end`. What no later piece needs is let go of. */
  private take(start: number, end: number): Uint8Array {
    const size = this.audio[0]!.length
    const first = Math.floor((start - this.keptFrom) / size)
    const chunks = this.audio.slice(first, Math.ceil((end - this.keptFrom) / size))
    const skipped = this.keptFrom + first * size
    const pcm = Buffer.concat(chunks).subarray(start - skipped, end - skipped)
    const needed = (this.waiting[0]?.from ?? this.from) - AROUND_BYTES
    const unneeded = Math.max(0, Math.floor((needed - this.keptFrom) / size))
    this.audio.splice(0, unneeded)
    this.keptFrom += unneeded * size
    return pcm
  }

  private report(): void {
    while (this.pieces[0]?.heard && !this.over.signal.aborted) {
      const { from, to, heard } = this.pieces.shift()!
      if (this.ahead?.from === from) this.ahead.text = null
      this.events.final(heard!.text, to / BYTES_PER_MS, undefined, heard!.language)
    }
    this.expect()
    if (!this.flushed || this.pieces.length || this.over.signal.aborted) return
    this.close()
    this.events.ended()
  }

  private logFailure(error: unknown): void {
    if (!this.over.signal.aborted) this.log("piece_failed", { provider: this.name, ...describeError(error) })
  }

  private fail(): void {
    if (this.over.signal.aborted) return
    this.close()
    this.events.failed()
  }
}

/** Of the words between two times, in seconds. */
function textOf(words: HeardPiece["words"], from: number, to: number): string {
  let before = 0
  const inside = words.filter(({ start, end }, i) => {
    // One without times is anywhere between the ones that have some.
    const begin = start ?? before
    const over = end ?? words.slice(i + 1).find((next) => next.start != null)?.start ?? begin
    const middle = (begin + over) / 2
    if (end != null) before = end
    return middle >= from && middle < to
  })
  return inside
    .map((word) => word.text)
    .join("")
    .trim()
}

const mean = (levels: number[]) => levels.reduce((sum, level) => sum + level, 0) / levels.length

/** How loud a pause is at most, next to how loud they talk. */
const quietFor = (levels: number[]) => QUIET * levels.toSorted((a, b) => a - b)[Math.floor(levels.length * 0.9)]!

/** Of a pause that ends before `end`. */
function sumBefore(levels: number[], end: number): number {
  let sum = 0
  for (let at = end - PAUSE; at < end; at++) sum += levels[at]!
  return sum
}

/** In the middle of the quietest moment, for someone who never pauses. */
function quietestAfter(levels: number[], start: number): number {
  let best = levels.length
  for (let end = start + PAUSE; end <= levels.length; end++) {
    if (sumBefore(levels, end) < sumBefore(levels, best)) best = end
  }
  return best - PAUSE / 2
}

/** What it answers goes wrong with is logged, so it has no more than the number. */
class AnswerError extends Error {
  constructor(readonly code: number) {
    super(`A provider answered ${code}`)
  }
}

export async function ask<Answer>(url: string | URL, init: RequestInit): Promise<Answer> {
  const res = await fetch(url, init)
  if (!res.ok) throw new AnswerError(res.status)
  return (await res.json()) as Answer
}

/** Gives the words what is between them in the text, which isn't a space in every language. */
export function withSpaces<Word extends { text: string }>(text: string, words: readonly Word[]): Word[] {
  let at = 0
  return words.map((word) => {
    const found = text.indexOf(word.text, at)
    if (found === -1 || /[\p{L}\p{N}]/u.test(text.slice(at, found))) return { ...word, text: ` ${word.text}` }
    const start = at
    at = found + word.text.length
    return { ...word, text: text.slice(start, at) }
  })
}
