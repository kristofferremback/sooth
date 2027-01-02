import {
  encodeFrame,
  MAX_FRAME_AUDIO_BYTES,
  type ClientMessage,
  type ServerMessage,
  type StartMessageInput,
  type TakeErrorCode,
  type TakeResult,
  type TidiedText,
} from "@sooth/protocol"
import { joinPieces } from "@sooth/protocol/writing"
import { ApiRequestError, type Api } from "./api"
import type { Models, OwnModels } from "./gateway"
import { TakeError } from "./take-error"

const RECONNECT_DELAYS_MS = [250, 500, 1_000, 2_000, 4_000]
/** The server says something every 5 seconds, so this long without a word means that the connection is dead. */
const SILENCE_MS = 15_000
/** A computer that is off, or on another network, doesn't answer at all. */
const GATEWAY_OPENS_WITHIN_MS = 5_000
/** Trying again would only get the same answer. */
const FATAL = new Set<TakeErrorCode>([
  "bad_message",
  "no_public_key",
  "superseded",
  "free_hour_used",
  "free_budget_used",
])

export interface TakeEvents {
  /** Everything heard so far: `partial` still changes, and `settled` only when some of it was someone else's. */
  live?(settled: string, partial: string): void
  /**
   * The take so far as it would be typed now. Each one replaces the one before. Null when some of it turned out to be
   * someone else's.
   */
  tidied?(tidied: TidiedText | null): void
  /** The hour is up. The take finishes by itself with the audio it has. */
  limit?(): void
  /** The codes of the languages that it was surely said in, for `hearLanguages`. */
  spoke?(languages: string[]): void
  /**
   * The connection failed and will be tried again. `attempt` counts from 1 and starts over when the take gets
   * further than before. Call `giveUp` to stop trying.
   */
  interrupted?(attempt: number, error: TakeError): void
}

/**
 * One dictation. Push 16 kHz mono s16le PCM as it is recorded, then `finish`. The audio is kept until `done`, and
 * sent again from where the server needs it whenever the connection drops.
 */
export class TakeClient {
  readonly id = createTakeId()
  /** The text, as soon as there is one. */
  readonly result: Promise<TakeResult>
  /** The server has saved the take, or has nothing to save. What a gateway made of it gets there from this device. */
  readonly done: Promise<void>
  private readonly resultReady = Promise.withResolvers<TakeResult>()
  private readonly ended = Promise.withResolvers<void>()
  private readonly audio = new AudioBuffer()
  private socket: WebSocket | null = null
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private silenceTimer: ReturnType<typeof setTimeout> | undefined
  private ready = false
  /** The server has heard of this take. */
  private started = false
  private sent = 0
  private settled: string[] = []
  private hasResult = false
  private finished = false
  private cancelled = false
  private over = false
  private attempt = 0
  private furthestReceived = 0
  private furthestSettled = 0
  private api: Api
  /** Null when Sooth's models hear it. */
  private own: OwnModels | null
  /** Their own models didn't do it the last time, so this time it may be Sooth's. */
  private ownFailed = false
  private problem: TakeError

  constructor(
    private readonly models: Api | Pick<Models, "forTake">,
    private readonly options: Omit<StartMessageInput, "type" | "takeId">,
    private readonly events: TakeEvents = {},
    private readonly silenceMs = SILENCE_MS,
  ) {
    ;({ api: this.api, own: this.own } = this.choose())
    this.problem = this.unreachable()
    this.result = this.resultReady.promise
    this.done = this.ended.promise
    // Either may be left unread, for example `done` after `result` failed.
    this.result.catch(() => {})
    this.done.catch(() => {})
    this.connect()
  }

  push(pcm: Uint8Array): void {
    if (this.finished || this.over || !pcm.length) return
    this.audio.append(pcm)
    this.sendAudio()
  }

  finish(): void {
    if (this.finished || this.over) return
    this.finished = true
    this.sendFinish()
  }

  /**
   * Makes the server forget the take, reconnecting for it if needed. `result` and `done` reject with `cancelled`
   * once it has. A take that is `done` is a recording: delete that instead.
   */
  cancel(): void {
    if (this.cancelled || this.over) return
    this.cancelled = true
    if (!this.started) this.end(cancelled())
    else if (this.ready) this.send({ type: "cancel" })
  }

  /** Whether someone's own models hear it, or heard it. */
  get byOwnModels(): boolean {
    return this.own !== null
  }

  /** Stops trying. `result` and `done` reject with what went wrong last. */
  giveUp(): void {
    this.end(this.problem)
  }

  /** Anew for each attempt: whoever changes their settings doesn't have to say it all again. */
  private choose(): { api: Api; own: OwnModels | null } {
    const models = "forTake" in this.models ? this.models.forTake() : this.models
    if (!("gateway" in models)) return { api: models, own: null }
    // Sooth has it already.
    if (this.hasResult && !this.own) return { api: this.api, own: null }
    if (this.ownFailed && models.meanwhile && !this.hasResult) return { api: models.home, own: null }
    return { api: models.gateway, own: models }
  }

  private connect(): void {
    const before = this.api.server
    try {
      ;({ api: this.api, own: this.own } = this.choose())
    } catch (error) {
      return this.end(error as TakeError)
    }
    // Another server hears all of it, from the start.
    if (this.api.server !== before && !this.hasResult) this.events.tidied?.(null)
    this.ready = false
    this.problem = this.unreachable()
    let opened = false
    let silent = false
    const socket = this.api.openSocket("/api/take")
    this.socket = socket
    const closed = (code: number) => {
      if (this.socket !== socket) return
      this.socket = null
      clearTimeout(this.silenceTimer)
      void this.disconnected(opened, silent, code)
    }
    const expectWord = (withinMs = this.silenceMs) => {
      clearTimeout(this.silenceTimer)
      this.silenceTimer = setTimeout(() => {
        silent = true
        closed(1006)
        socket.close()
      }, withinMs)
    }
    expectWord(this.own ? Math.min(GATEWAY_OPENS_WITHIN_MS, this.silenceMs) : this.silenceMs)
    socket.addEventListener("open", () => {
      if (this.socket !== socket) return
      opened = true
      this.started = true
      expectWord()
      const sealTo = this.own && this.options.save !== false ? this.own.sealTo : undefined
      this.send({ type: "start", takeId: this.id, ...this.options, sealTo })
    })
    socket.addEventListener("message", ({ data }) => {
      if (this.socket !== socket) return
      expectWord()
      this.receive(JSON.parse(data as string) as ServerMessage)
    })
    socket.addEventListener("close", ({ code }) => closed(code))
  }

  private receive(message: ServerMessage): void {
    switch (message.type) {
      case "alive":
        return
      case "tidied":
        if (!this.hasResult && !this.cancelled) this.events.tidied?.(message)
        return
      case "ready":
        this.ready = true
        if (this.cancelled) return this.send({ type: "cancel" })
        this.settled = message.settled ? [message.settled] : []
        this.sent = message.received
        this.noteProgress(message.received)
        this.showLive("")
        this.sendAudio()
        if (this.finished) this.sendFinish()
        return
      case "partial":
        return this.showLive(message.text)
      case "final":
        this.settled.push(message.text)
        this.noteProgress()
        return this.showLive("")
      case "changed":
        this.settled = message.settled ? [message.settled] : []
        if (!this.hasResult && !this.cancelled) this.events.tidied?.(null)
        return this.showLive("")
      case "limit":
        this.finished = true
        return this.events.limit?.()
      case "result": {
        if (this.cancelled) return
        const { text, raw, cleanup, languages } = message
        if (!this.hasResult) {
          this.attempt = 0
          this.events.spoke?.(languages)
        }
        this.hasResult = true
        this.resultReady.resolve({ text, raw, cleanup })
        if (!raw || this.options.save === false) this.end()
        return
      }
      case "saved":
        // The server closes after this, and a cancelled take then deletes its recording.
        if (this.cancelled) return
        if (!this.own) return this.end()
        this.hangUp()
        void this.relay(this.own)
        return
      case "error":
        this.problem = new TakeError(message.code, message.message, this.own?.gateway.name)
        if (this.isFatal(message.code)) this.end(this.problem)
    }
  }

  private isFatal(code: TakeErrorCode): boolean {
    // Refused before `ready`, it means the server has no key for the model rather than an outage.
    if (code === "transcription_unavailable") return !this.ready
    return FATAL.has(code)
  }

  private async disconnected(opened: boolean, silent: boolean, code: number): Promise<void> {
    if (this.over) return
    // The server closes normally once it has read the cancel, or when it had already saved the take.
    if (this.cancelled && this.ready && (code === 1000 || code === 1005)) {
      const saves = this.finished && this.options.save !== false
      const deleted = !saves || (await this.deleteRecording())
      if (this.over) return
      if (deleted) return this.end(cancelled())
    }
    // Nothing gets home from there without this device.
    if (this.cancelled && this.own) return this.end(cancelled())
    // A WebSocket doesn't say why it was refused, so ask over HTTP whether it was the token.
    if (!opened && !silent) {
      const error = await (this.own ? this.own.gateway.about() : this.api.me()).then(
        () => null,
        (error: unknown) => error,
      )
      if (this.over) return
      if (error instanceof ApiRequestError && error.status === 401) {
        if (!this.own) return this.end(new TakeError("unauthorized", error.message))
        this.problem = this.notLinked(error.message)
      }
    }
    if (this.own) {
      // One that doesn't know the link can be reached, so it isn't for Sooth.
      const away = !opened && this.problem.code !== "not_linked"
      this.ownFailed = away || this.problem.code === "transcription_unavailable"
      if (!this.choose().own) return this.connect()
    } else if (!opened) this.ownFailed = false
    this.tryAgain(() => this.connect())
  }

  private tryAgain(again: () => void): void {
    this.attempt++
    const delay = RECONNECT_DELAYS_MS[Math.min(this.attempt, RECONNECT_DELAYS_MS.length) - 1]
    this.retryTimer = setTimeout(again, delay)
    this.events.interrupted?.(this.attempt, this.problem)
  }

  /** Brings what the gateway made to where it is kept. Each step can be done again. */
  private async relay(own: OwnModels): Promise<void> {
    const { gateway, home } = own
    let from: Api = gateway
    try {
      const sealed = this.cancelled ? null : await gateway.sealedRecording(this.id)
      from = home
      if (sealed && !this.cancelled) await home.addRecording(this.id, sealed)
      if (this.cancelled) await home.deleteRecording(this.id)
      this.end(this.cancelled ? cancelled() : undefined)
      // When that fails, the gateway throws it away after a while.
      void gateway.deleteRecording(this.id).catch(() => {})
    } catch (error) {
      if (this.over) return
      const { status, message } = error as ApiRequestError
      if (from === gateway && status === 404) {
        // It lost the recording, but the audio is still here.
        return this.tryAgain(() => this.connect())
      }
      if (status === 401) {
        if (from === home) return this.end(new TakeError("unauthorized", message))
        this.problem = this.notLinked(message)
        return this.tryAgain(() => this.connect())
      }
      // Sent again, it would only be refused again.
      const refused = from === home && status !== null && status >= 400 && status < 500
      if (refused) return this.end(new TakeError("save_failed", message))
      this.problem = from === gateway ? this.unreachable() : new TakeError("unreachable", message)
      // Someone who doesn't use it any more doesn't get it from there either.
      this.tryAgain(() => (from === gateway && !this.choose().own ? this.connect() : void this.relay(own)))
    }
  }

  /** Until they connect it again. */
  private notLinked(message: string): TakeError {
    return new TakeError("not_linked", message, this.own!.gateway.name)
  }

  private unreachable(): TakeError {
    if (this.own) return new TakeError("unreachable", `Couldn't reach ${this.own.gateway.name}`, this.own.gateway.name)
    return new TakeError("unreachable", "The connection to the server was lost")
  }

  private deleteRecording(): Promise<boolean> {
    return this.api.deleteRecording(this.id).then(
      () => true,
      () => false,
    )
  }

  private noteProgress(received = 0): void {
    const settled = joinPieces(this.settled).length
    if (received <= this.furthestReceived && settled <= this.furthestSettled) return
    this.attempt = 0
    this.furthestReceived = Math.max(this.furthestReceived, received)
    this.furthestSettled = Math.max(this.furthestSettled, settled)
  }

  private showLive(partial: string): void {
    if (!this.hasResult && !this.cancelled) this.events.live?.(joinPieces(this.settled), partial)
  }

  private sendAudio(): void {
    if (!this.ready || this.cancelled) return
    while (this.sent < this.audio.length) {
      const chunk = this.audio.slice(this.sent, this.sent + MAX_FRAME_AUDIO_BYTES)
      this.socket?.send(encodeFrame(this.sent, chunk))
      this.sent += chunk.length
    }
  }

  private sendFinish(): void {
    if (this.ready && !this.cancelled) this.send({ type: "finish", bytes: this.audio.length })
  }

  private send(message: ClientMessage | StartMessageInput): void {
    this.socket?.send(JSON.stringify(message))
  }

  private hangUp(): void {
    clearTimeout(this.silenceTimer)
    const { socket } = this
    this.socket = null
    this.ready = false
    socket?.close()
  }

  private end(error?: TakeError): void {
    if (this.over) return
    this.over = true
    clearTimeout(this.retryTimer)
    this.hangUp()
    this.audio.clear()
    if (!error) return this.ended.resolve()
    this.resultReady.reject(error)
    this.ended.reject(error)
  }
}

const cancelled = () => new TakeError("cancelled", "The take was cancelled")

function createTakeId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return `take_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`
}

class AudioBuffer {
  length = 0
  private bytes = new Uint8Array(256 * 1024)

  append(chunk: Uint8Array): void {
    const needed = this.length + chunk.length
    if (needed > this.bytes.length) {
      const grown = new Uint8Array(Math.max(needed, this.bytes.length * 2))
      grown.set(this.bytes.subarray(0, this.length))
      this.bytes = grown
    }
    this.bytes.set(chunk, this.length)
    this.length = needed
  }

  slice(from: number, to: number): Uint8Array {
    return this.bytes.subarray(from, Math.min(to, this.length))
  }

  clear(): void {
    this.bytes = new Uint8Array(0)
    this.length = 0
  }
}
