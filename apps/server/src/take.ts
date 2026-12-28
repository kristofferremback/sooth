import {
  BYTES_PER_MS,
  MAX_TAKE_MS,
  type ServerMessage,
  type Settings,
  type StartMessage,
  type TakeErrorCode,
  type TakeResult,
} from "@sooth/protocol"
import type { TakeCleanup } from "./cleanup"
import { describeError, type Log } from "./log"
import { PcmBuffer } from "./pcm"
import type { FinishedTake } from "./recordings"
import type { Timing } from "./timing"
import type { Upstream } from "./transcription"
import { Stretch } from "./transcription/stretch"

const MAX_BYTES = MAX_TAKE_MS * BYTES_PER_MS

export interface TakeClient {
  send(message: ServerMessage): void
  close(): void
}

export interface TakeOptions {
  id: string
  userId: string
  settings: Settings
  context: StartMessage["context"]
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
  private readonly stretches: Stretch[]
  private readonly transcribed = Promise.withResolvers<void>()
  private readonly settled: string[] = []
  private shownPartial = ""
  private finishBytes: number | null = null
  private limited = false
  private result: TakeResult | null = null
  private saving: Promise<void> | null = null
  private saved = false
  private gone = false
  private work: Promise<void> = Promise.resolve()
  private resumeTimer: Timer | undefined

  constructor(
    private readonly options: TakeOptions,
    private readonly deps: TakeDeps,
  ) {
    this.stretches = [this.createStretch(0)]
  }

  /** Resolves when a finished take has been delivered and saved. */
  get idle(): Promise<void> {
    return this.work
  }

  isClient(client: TakeClient): boolean {
    return this.client === client
  }

  attach(client: TakeClient): void {
    clearTimeout(this.resumeTimer)
    this.client?.send({ type: "error", code: "superseded", message: "This take continued on another connection" })
    this.client?.close()
    this.client = client
    this.send({ type: "ready", received: this.audio.length, settled: this.settled.join(" ") })
    if (this.limited) this.send({ type: "limit" })
    if (!this.result) return
    this.send({ type: "result", ...this.result })
    if (!this.options.publicKey) this.client.close()
    else if (this.saved) this.sendSaved()
    else if (!this.saving) this.work = this.persist()
  }

  detach(client: TakeClient): void {
    if (this.client !== client) return
    this.client = null
    this.expireUnlessResumed()
  }

  /** False when bytes before `offset` are missing. */
  receive(offset: number, audio: Uint8Array): boolean {
    if (this.phase !== "recording") return true
    const { length } = this.audio
    if (offset > length) return false
    const fresh = audio.subarray(length - offset, MAX_BYTES - offset)
    if (!fresh.length) return true
    this.audio.append(fresh)
    this.stretches.at(-1)!.pump()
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

  cancel(): void {
    const { saving } = this
    this.drop()
    if (!saving) return
    const { userId, id } = this.options
    void saving
      .catch(() => {})
      .then(() => this.deps.discard(userId, id))
      .catch((error) => this.deps.log("discard_failed", { takeId: id, ...describeError(error) }))
  }

  /** Lets the client go to another server, which will ask for the whole take. */
  abandon(): void {
    const { client } = this
    this.drop()
    client?.close()
  }

  private createStretch(start: number): Stretch {
    return new Stretch(start, this.audio, this.deps.upstream, this.deps.timing, {
      changed: (stretch, isFinal) => this.advance(stretch, isFinal),
      unavailable: () => this.fail("transcription_unavailable", "The transcription service isn't responding"),
    })
  }

  private completeWhenReceived(): void {
    if (this.finishBytes !== null && this.audio.length >= this.finishBytes) this.work = this.complete()
  }

  private advance(stretch: Stretch, isFinal: boolean): void {
    if (this.gone) return
    if (isFinal && stretch.rotationDue) this.rotate(stretch)
    let front = this.stretches[0]
    while (front) {
      for (const text of front.finals.splice(0)) this.settle(text)
      if (!front.done) break
      this.stretches.shift()
      front = this.stretches[0]
    }
    if (!front) return this.transcribed.resolve()
    if (front.partial === this.shownPartial) return
    this.shownPartial = front.partial
    this.send({ type: "partial", text: front.partial })
  }

  /** Later stretches wait for earlier ones in `advance`, so finals stay in order. */
  private rotate(stretch: Stretch): void {
    const { sent, end } = stretch
    this.deps.log("provider_rotated", { takeId: this.options.id, atMs: Math.round(sent / BYTES_PER_MS) })
    const next = this.createStretch(sent)
    this.stretches.push(next)
    if (end !== null) next.finishAt(end)
    stretch.finishAt(sent)
  }

  private settle(text: string): void {
    this.settled.push(text)
    this.shownPartial = ""
    this.deps.cleanup.add(text)
    this.send({ type: "final", text })
  }

  private async complete(): Promise<void> {
    this.phase = "finishing"
    const startedAt = performance.now()
    this.stretches.at(-1)!.finishAt(this.audio.length)
    await this.transcribed.promise
    if (this.gone) return
    const transcribedAt = performance.now()

    const raw = this.settled.join(" ")
    if (!raw) {
      this.send({ type: "result", text: "", raw: "", cleanup: "off" })
      const { client } = this
      this.drop()
      client?.close()
      return
    }

    const { text, outcome } = await this.deps.cleanup.finish()
    if (this.gone) return
    this.result = { text, raw, cleanup: outcome }
    this.phase = "done"
    this.send({ type: "result", ...this.result })
    this.deps.log("take_result", {
      takeId: this.options.id,
      transcriptionModel: this.options.settings.transcriptionModel,
      audioMs: Math.round(this.audio.length / BYTES_PER_MS),
      transcribeMs: Math.round(transcribedAt - startedAt),
      cleanupMs: Math.round(performance.now() - transcribedAt),
      cleanup: outcome,
    })
    if (!this.client) this.expireUnlessResumed()
    if (this.options.publicKey) {
      await this.persist()
    } else {
      this.audio.release()
      this.client?.close()
    }
  }

  private async persist(): Promise<void> {
    const { id, userId, publicKey, settings, context } = this.options
    this.saving = this.deps.save({
      id,
      userId,
      publicKey: publicKey!,
      createdAt: this.createdAt,
      pcm: this.audio.view(),
      models: settings,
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

  private sendSaved(): void {
    this.send({ type: "saved", recordingId: this.options.id })
    this.client?.close()
  }

  private fail(code: TakeErrorCode, message: string): void {
    this.deps.log("take_failed", { takeId: this.options.id, code })
    this.send({ type: "error", code, message })
    this.abandon()
  }

  /** A finished take is delivered and saved however long that takes, so only a waiting one expires. */
  private expireUnlessResumed(): void {
    clearTimeout(this.resumeTimer)
    if (this.phase !== "finishing") this.resumeTimer = setTimeout(() => this.drop(), this.deps.timing.resumeMs)
  }

  private drop(): void {
    if (this.gone) return
    this.gone = true
    this.client = null
    clearTimeout(this.resumeTimer)
    for (const stretch of this.stretches) stretch.close()
    this.deps.cleanup.cancel()
    this.deps.onGone()
  }

  private send(message: ServerMessage): void {
    this.client?.send(message)
  }
}
