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
import { ApiRequestError, type Api } from "./api"

const RECONNECT_DELAYS_MS = [250, 500, 1_000, 2_000, 4_000]
/** The server says something every 5 seconds, so this long without a word means that the connection is dead. */
const SILENCE_MS = 15_000
/** Trying again would only get the same answer. */
const FATAL = new Set<TakeErrorCode>([
  "bad_message",
  "no_public_key",
  "superseded",
  "free_hour_used",
  "free_budget_used",
])

export class TakeError extends Error {
  constructor(
    readonly code: TakeErrorCode | "unauthorized" | "unreachable" | "cancelled",
    message: string,
  ) {
    super(message)
  }
}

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
  /** The server has saved the take, or has nothing to save. */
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
  private problem = unreachable()

  constructor(
    private readonly api: Api,
    private readonly options: Omit<StartMessageInput, "type" | "takeId">,
    private readonly events: TakeEvents = {},
    private readonly silenceMs = SILENCE_MS,
  ) {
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

  /** Stops trying. `result` and `done` reject with what went wrong last. */
  giveUp(): void {
    this.end(this.problem)
  }

  private connect(): void {
    this.ready = false
    this.problem = unreachable()
    let opened = false
    const socket = this.api.openSocket("/api/take")
    this.socket = socket
    const closed = (code: number) => {
      if (this.socket !== socket) return
      this.socket = null
      clearTimeout(this.silenceTimer)
      void this.disconnected(opened, code)
    }
    const expectWord = () => {
      clearTimeout(this.silenceTimer)
      this.silenceTimer = setTimeout(() => {
        closed(1006)
        socket.close()
      }, this.silenceMs)
    }
    expectWord()
    socket.addEventListener("open", () => {
      if (this.socket !== socket) return
      opened = true
      this.started = true
      this.send({ type: "start", takeId: this.id, ...this.options })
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
        const { text, raw, cleanup } = message
        if (!this.hasResult) this.attempt = 0
        this.hasResult = true
        this.resultReady.resolve({ text, raw, cleanup })
        if (!raw || this.options.save === false) this.end()
        return
      }
      case "saved":
        // The server closes after this, and a cancelled take then deletes its recording.
        if (!this.cancelled) this.end()
        return
      case "error":
        this.problem = new TakeError(message.code, message.message)
        if (this.isFatal(message.code)) this.end(this.problem)
    }
  }

  private isFatal(code: TakeErrorCode): boolean {
    // Refused before `ready`, it means the server has no key for the model rather than an outage.
    if (code === "transcription_unavailable") return !this.ready
    return FATAL.has(code)
  }

  private async disconnected(opened: boolean, code: number): Promise<void> {
    if (this.over) return
    // The server closes normally once it has read the cancel, or when it had already saved the take.
    if (this.cancelled && this.ready && (code === 1000 || code === 1005)) {
      const saves = this.finished && this.options.save !== false
      const deleted = !saves || (await this.deleteRecording())
      if (this.over) return
      if (deleted) return this.end(cancelled())
    }
    // A WebSocket doesn't say why it was refused, so ask over HTTP whether it was the token.
    if (!opened) {
      const error = await this.api.me().then(
        () => null,
        (error: unknown) => error,
      )
      if (this.over) return
      if (error instanceof ApiRequestError && error.status === 401) {
        return this.end(new TakeError("unauthorized", error.message))
      }
    }
    this.attempt++
    const delay = RECONNECT_DELAYS_MS[Math.min(this.attempt, RECONNECT_DELAYS_MS.length) - 1]
    this.retryTimer = setTimeout(() => this.connect(), delay)
    this.events.interrupted?.(this.attempt, this.problem)
  }

  private deleteRecording(): Promise<boolean> {
    return this.api.deleteRecording(this.id).then(
      () => true,
      () => false,
    )
  }

  private noteProgress(received = 0): void {
    const settled = this.settled.join(" ").length
    if (received <= this.furthestReceived && settled <= this.furthestSettled) return
    this.attempt = 0
    this.furthestReceived = Math.max(this.furthestReceived, received)
    this.furthestSettled = Math.max(this.furthestSettled, settled)
  }

  private showLive(partial: string): void {
    if (!this.hasResult && !this.cancelled) this.events.live?.(this.settled.join(" "), partial)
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

  private end(error?: TakeError): void {
    if (this.over) return
    this.over = true
    clearTimeout(this.retryTimer)
    clearTimeout(this.silenceTimer)
    const { socket } = this
    this.socket = null
    this.ready = false
    socket?.close()
    this.audio.clear()
    if (!error) return this.ended.resolve()
    this.resultReady.reject(error)
    this.ended.reject(error)
  }
}

const unreachable = () => new TakeError("unreachable", "The connection to the server was lost")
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
