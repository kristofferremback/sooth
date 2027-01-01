import type {
  Change,
  LiveMessage,
  LiveRequest,
  OpenedRecording,
  RecordingPayload,
  RecordingSummary,
} from "@sooth/protocol"
import type { Api } from "./api"
import { Models, type OwnModels, type Reach } from "./gateway"
import { LiveSettings, type PieceKeys } from "./live-settings"
import { Runs } from "./runs"
import { TakePages } from "./take-pages"
import { Tries } from "./tries"
import { WordCounter } from "./word-count"

const RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 5_000, 15_000, 60_000]
/** The server says something every 25 seconds. */
const SILENCE_MS = 60_000
/** After this long without a word, someone who comes back doesn't have to wait for the rest of it. */
const STALE_MS = 30_000

/** What only a device with the recovery key can do. */
export interface AccountKeys {
  pieces: PieceKeys
  sealTo: OwnModels["sealTo"]
  openTake(sealed: RecordingSummary): Promise<OpenedRecording>
  sealTake(id: string, payload: RecordingPayload): Promise<string>
}

/**
 * The settings and takes of an account on a device that can open them. While `listen` is on, the server sends each piece
 * that any device changes, and after a pause only those that changed meanwhile.
 */
export class LiveAccount {
  readonly takes: TakePages
  readonly runs: Runs
  readonly tries: Tries
  readonly models: Models
  readonly words: WordCounter
  private socket: WebSocket | null = null
  private listening = false
  private attempt = 0
  private lastWord = 0
  private timer: ReturnType<typeof setTimeout> | undefined

  private constructor(
    private readonly api: Api,
    keys: AccountKeys,
    readonly settings: LiveSettings,
    /** Everything up to this change is here. */
    private number: number,
    reach: Reach | null,
  ) {
    this.takes = new TakePages(api, keys.openTake)
    this.runs = new Runs(api, this.takes, settings, keys.sealTake)
    this.models = new Models(api, settings, keys.sealTo, reach)
    this.tries = new Tries(api, settings, this.models, keys.openTake)
    this.words = new WordCounter(api, settings, keys.openTake)
  }

  /** `reach` is null where someone's own models can't be used. */
  static async load(api: Api, keys: AccountKeys, reach: Reach | null): Promise<LiveAccount> {
    const { settings, number } = await LiveSettings.load(api, keys.pieces)
    return new LiveAccount(api, keys, settings, number, reach)
  }

  async deleteTake(id: string): Promise<void> {
    await this.takes.remove(id)
    this.unpin(id)
  }

  /** When that fails, whoever tries their instructions later leaves out what is gone. */
  private unpin(id: string): void {
    if (this.settings.getExamples().includes(id)) void this.settings.removeExample(id).catch(() => {})
  }

  /** Until the function that this returns is called. */
  listen = (): (() => void) => {
    this.listening = true
    this.attempt = 0
    this.connect()
    return () => {
      this.listening = false
      this.words.rest()
      this.disconnect()
    }
  }

  /** Someone came back, or the network did. */
  wake = (): void => {
    if (!this.listening || (this.socket && Date.now() - this.lastWord < STALE_MS)) return
    this.attempt = 0
    this.connect()
  }

  private connect(): void {
    this.disconnect()
    const socket = this.api.openSocket("/api/live")
    this.socket = socket
    let opened = false
    const lost = () => {
      if (this.socket !== socket) return
      this.disconnect()
      // A refused socket doesn't say why. Any other request does, and tells the app when this device is signed out.
      if (!opened) void this.api.me().catch(() => {})
      const delay = RECONNECT_DELAYS_MS[Math.min(this.attempt++, RECONNECT_DELAYS_MS.length - 1)]
      this.timer = setTimeout(() => this.connect(), delay)
    }
    const expectWord = () => {
      this.lastWord = Date.now()
      clearTimeout(this.timer)
      this.timer = setTimeout(lost, SILENCE_MS)
    }
    expectWord()
    const ask = () => socket.send(JSON.stringify({ after: this.number } satisfies LiveRequest))
    socket.addEventListener("open", () => {
      if (this.socket !== socket) return
      opened = true
      ask()
    })
    socket.addEventListener("message", ({ data }) => {
      if (this.socket !== socket) return
      expectWord()
      const message = JSON.parse(data as string) as LiveMessage
      if (message.type !== "changes") return
      this.attempt = 0
      this.receive(message.changes)
      if (message.more) ask()
    })
    socket.addEventListener("error", lost)
    socket.addEventListener("close", lost)
  }

  private receive(changes: Change[]): void {
    const takes: RecordingSummary[] = []
    for (const change of changes) {
      this.number = Math.max(this.number, change.number)
      if (change.kind === "piece") void this.settings.receive(change.piece)
      else if (change.kind === "take") takes.push(change.take)
      else {
        this.takes.forget(change.id)
        this.unpin(change.id)
      }
    }
    if (!takes.length) return
    void this.takes.receive(takes)
    this.words.keepUp()
  }

  private disconnect(): void {
    clearTimeout(this.timer)
    const { socket } = this
    this.socket = null
    socket?.close()
  }
}
