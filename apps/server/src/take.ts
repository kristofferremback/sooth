import {
  BYTES_PER_MS,
  MAX_TAKE_MS,
  type ServerMessage,
  type Settings,
  type StartMessage,
  type TakeErrorCode,
  type TakeResult,
} from "@sooth/protocol"
import { nameOfLanguage } from "@sooth/protocol/languages"
import { joinPieces, splitWords } from "@sooth/protocol/writing"
import type { TakeCleanup } from "./cleanup"
import { describeError, type Log } from "./log"
import { PcmBuffer } from "./pcm"
import type { FinishedTake } from "./recordings"
import type { Timing } from "./timing"
import type { Upstream } from "./transcription"
import { Feed } from "./transcription/feed"
import { MyVoice } from "./transcription/my-voice"

const MAX_BYTES = MAX_TAKE_MS * BYTES_PER_MS
/** The models often take a shorter text for another language. */
const SURE_OF_LANGUAGE_WORDS = 8

export interface TakeClient {
  send(message: ServerMessage): void
  close(): void
}

export interface TakeOptions {
  id: string
  userId: string
  settings: Settings
  context: StartMessage["context"]
  onlyMyVoice: boolean
  /** Null when the take isn't to be saved. */
  publicKey: Uint8Array | null
}

export interface TakeDeps {
  upstream: Upstream
  cleanup: TakeCleanup
  save(take: FinishedTake): Promise<void>
  discard(userId: string, id: string): Promise<void>
  /** The take is over and can be forgotten. */
  onGone(): void
  timing: Timing
  log: Log
}

/** One dictation, from its first audio until it is saved or cancelled. Clients come and go. */
export class Take {
  /** `done` once there is a result. */
  phase: "recording" | "finishing" | "done" = "recording"
  private client: TakeClient | null = null
  private readonly createdAt = Date.now()
  private readonly audio = new PcmBuffer()
  private readonly feed: Feed
  private readonly transcribed = Promise.withResolvers<void>()
  private settled: string[] = []
  /** What is being tidied up also has something that isn't settled, in case nothing more is said. */
  private expecting = false
  private readonly languages = new Set<string>()
  private shownPartial = ""
  private finishBytes: number | null = null
  private limited = false
  private result: TakeResult | null = null
  private saving: Promise<void> | null = null
  private saved = false
  private gone = false
  private work: Promise<void> = Promise.resolve()
  private idleTimer: Timer | undefined
  private readonly ended = Promise.withResolvers<void>()
  /** Resolves once the models have nothing left to do for it. */
  readonly over = this.ended.promise

  constructor(
    readonly options: TakeOptions,
    private readonly deps: TakeDeps,
  ) {
    const words = {
      partial: (text: string) => this.showPartial(text),
      final: (text: string) => this.settle(text),
      changed: (finals: string[]) => this.resettle(finals),
    }
    const mine = options.onlyMyVoice ? new MyVoice(this.audio, words) : null
    this.feed = new Feed(this.audio, deps.upstream, deps.timing, {
      partial: (...heard) => (mine ?? words).partial(...heard),
      final: (text, spoken, language) => {
        // It may have been someone else who said it.
        if (!mine) this.noteLanguage(text, language)
        ;(mine ?? words).final(text, spoken)
      },
      sameVoice: (from, to) => mine?.sameVoice(from, to),
      // No model that does this tells voices apart.
      expected: (text) => this.expect(text),
      done: () => this.transcribed.resolve(),
      unavailable: () => this.fail("transcription_unavailable", "The transcription service isn't responding"),
    })
    deps.cleanup.onTidied = (tidied) => {
      if (!this.expecting) this.send({ type: "tidied", ...tidied })
    }
  }

  /** Resolves when a finished take has been delivered and saved. */
  get idle(): Promise<void> {
    return this.work
  }

  isClient(client: TakeClient): boolean {
    return this.client === client
  }

  attach(client: TakeClient): void {
    clearTimeout(this.idleTimer)
    this.client?.send({ type: "error", code: "superseded", message: "This take continued on another connection" })
    this.client?.close()
    this.client = client
    if (this.phase === "recording") this.expireWhenIdle()
    this.send({ type: "ready", received: this.audio.length, settled: joinPieces(this.settled) })
    if (this.limited) this.send({ type: "limit" })
    if (!this.result) {
      const { tidied } = this.deps.cleanup
      if (tidied && !this.expecting) this.send({ type: "tidied", ...tidied })
      // What the client has tidied may have been taken back while it was away.
      else if (this.options.onlyMyVoice && this.settled.length)
        this.send({ type: "changed", settled: joinPieces(this.settled) })
      return
    }
    this.sendResult(this.result)
    if (!this.options.publicKey) this.client.close()
    else if (this.saved) this.sendSaved()
    else if (!this.saving) this.work = this.persist()
  }

  detach(client: TakeClient): void {
    if (this.client !== client) return
    this.client = null
    this.expireWhenIdle()
  }

  /** False when bytes before `offset` are missing. */
  receive(offset: number, audio: Uint8Array): boolean {
    if (this.phase !== "recording") return true
    const { length } = this.audio
    if (offset > length) return false
    const fresh = audio.subarray(length - offset, MAX_BYTES - offset)
    if (!fresh.length) return true
    this.expireWhenIdle()
    this.audio.append(fresh)
    this.feed.pump()
    if (this.audio.length === MAX_BYTES) {
      this.limited = true
      this.send({ type: "limit" })
      this.work = this.complete()
    } else {
      this.completeWhenReceived()
    }
    return true
  }

  finish(bytes: number): void {
    if (this.phase !== "recording") return
    this.finishBytes = bytes
    this.completeWhenReceived()
  }

  /** Resolves when nothing of it is stored any more. */
  async cancel(): Promise<void> {
    const { saving } = this
    this.abandon()
    if (!saving) return
    const { userId, id } = this.options
    await saving
      .catch(() => {})
      .then(() => this.deps.discard(userId, id))
      .catch((error) => this.deps.log("discard_failed", { takeId: id, ...describeError(error) }))
  }

  /** A client that wants to go on asks for the whole take again, maybe from another server. */
  abandon(): void {
    const { client } = this
    this.drop()
    client?.close()
  }

  private completeWhenReceived(): void {
    if (this.finishBytes !== null && this.audio.length >= this.finishBytes) this.work = this.complete()
  }

  private showPartial(text: string): void {
    if (text === this.shownPartial) return
    this.shownPartial = text
    this.send({ type: "partial", text })
  }

  private settle(text: string): void {
    this.settled.push(text)
    this.shownPartial = ""
    this.send({ type: "final", text })
    if (this.expecting) this.expectNothing()
    else this.deps.cleanup.add(text)
  }

  private expect(text: string): void {
    this.expecting = true
    this.deps.cleanup.replace([...this.settled, text], { atOnce: true })
  }

  /** Keeps what was tidied up of what is settled by now. */
  private expectNothing(): void {
    this.expecting = false
    this.deps.cleanup.replace(this.settled)
  }

  private noteLanguage(text: string, heardAs?: string): void {
    // Some say "swe", or "pt-BR".
    const code = /^[a-z]{2,3}/i.exec(heardAs ?? "")?.[0]
    if (!code || splitWords(text).filter((word) => /\p{L}/u.test(word)).length < SURE_OF_LANGUAGE_WORDS) return
    const { language } = new Intl.Locale(code)
    if (nameOfLanguage(language)) this.languages.add(language)
  }

  private resettle(finals: string[]): void {
    this.settled = finals
    this.shownPartial = ""
    this.send({ type: "changed", settled: joinPieces(finals) })
    this.deps.cleanup.replace(finals)
  }

  private async complete(): Promise<void> {
    this.phase = "finishing"
    clearTimeout(this.idleTimer)
    const startedAt = performance.now()
    this.feed.finishAt(this.audio.length)
    await this.transcribed.promise
    if (this.gone) return
    const transcribedAt = performance.now()
    if (this.expecting) this.expectNothing()

    const raw = joinPieces(this.settled)
    if (!raw) {
      this.sendResult({ text: "", raw: "", cleanup: "off" })
      const { client } = this
      this.drop()
      client?.close()
      return
    }

    const { text, outcome } = await this.deps.cleanup.finish()
    if (this.gone) return
    this.result = { text, raw, cleanup: outcome }
    this.phase = "done"
    this.ended.resolve()
    this.sendResult(this.result)
    this.deps.log("take_result", {
      takeId: this.options.id,
      transcriptionModel: this.options.settings.transcriptionModel,
      audioMs: Math.round(this.audio.length / BYTES_PER_MS),
      transcribeMs: Math.round(transcribedAt - startedAt),
      cleanupMs: Math.round(performance.now() - transcribedAt),
      cleanup: outcome,
    })
    if (!this.client) this.expireWhenIdle()
    if (this.options.publicKey) {
      await this.persist()
    } else {
      this.audio.release()
      this.client?.close()
    }
  }

  private async persist(): Promise<void> {
    const { id, userId, publicKey, settings, context } = this.options
    const { transcriptionModel, cleanupModel, cleanupLevel } = settings
    this.saving = this.deps.save({
      id,
      userId,
      publicKey: publicKey!,
      createdAt: this.createdAt,
      pcm: this.audio.view(),
      // Not all the settings: the server can read this, and someone's words and instructions are none of its business.
      models: { transcriptionModel, cleanupModel, cleanupLevel },
      payload: { ...this.result!, words: settings.words, context },
    })
    try {
      await this.saving
      this.saved = true
      this.audio.release()
      this.sendSaved()
    } catch (error) {
      this.saving = null
      this.deps.log("save_failed", { takeId: id, ...describeError(error) })
      this.send({ type: "error", code: "save_failed", message: "The recording couldn't be saved" })
      this.client?.close()
    }
  }

  private sendResult(result: TakeResult): void {
    this.send({ type: "result", ...result, languages: [...this.languages] })
  }

  private sendSaved(): void {
    this.send({ type: "saved", recordingId: this.options.id })
    this.client?.close()
  }

  private fail(code: TakeErrorCode, message: string): void {
    this.deps.log("take_failed", { takeId: this.options.id, code })
    this.send({ type: "error", code, message })
    this.abandon()
  }

  /**
   * For a take that waits for audio, also from a client that is there but sends nothing, or for a client to fetch the
   * result. A finished take is delivered and saved however long that takes.
   */
  private expireWhenIdle(): void {
    clearTimeout(this.idleTimer)
    if (this.phase !== "finishing") this.idleTimer = setTimeout(() => this.abandon(), this.deps.timing.idleMs)
  }

  private drop(): void {
    if (this.gone) return
    this.gone = true
    this.ended.resolve()
    this.client = null
    clearTimeout(this.idleTimer)
    this.feed.close()
    this.deps.cleanup.cancel()
    this.deps.onGone()
  }

  private send(message: ServerMessage): void {
    this.client?.send(message)
  }
}
