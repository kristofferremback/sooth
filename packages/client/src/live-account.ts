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
import { LiveSettings, type KeptPieces, type PieceKeys } from "./live-settings"
import { Runs } from "./runs"
import { TakePages, type Take } from "./take-pages"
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

/** What a device keeps of an account, so that its screens are whole before the server has answered. */
export interface KeptAccount {
  pieces: KeptPieces
  takes: Take[]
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
  private catchingUp: Promise<void> | null = null

  private constructor(
    private readonly api: Api,
    keys: AccountKeys,
    readonly settings: LiveSettings,
    /** Everything up to this change is here. Null for what was kept, until the server has said what is new. */
    private number: number | null,
    reach: Reach | null,
    takes: Take[] = [],
  ) {
    this.takes = new TakePages(api, keys.openTake, takes, this.catchUp)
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

  /** As it was when it was kept, until the server has answered. */
  static resume(api: Api, keys: AccountKeys, reach: Reach | null, kept: KeptAccount): LiveAccount {
    return new LiveAccount(api, keys, LiveSettings.resume(api, keys.pieces, kept.pieces), null, reach, kept.takes)
  }

  keep = (): KeptAccount => ({ pieces: this.settings.kept(), takes: this.takes.kept() })

  /** Before any takes are asked for, so that what changes after them is sent. */
  private catchUp = async (): Promise<void> => {
    if (this.number !== null) return
    this.catchingUp ??= this.settings
      .pull()
      .then((number) => void (this.number ??= number))
      .finally(() => (this.catchingUp = null))
    await this.catchingUp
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
    const ask = () => socket.send(JSON.stringify({ after: this.number! } satisfies LiveRequest))
    socket.addEventListener("open", () => {
      if (this.socket !== socket) return
      opened = true
      this.catchUp().then(() => this.socket === socket && ask(), lost)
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
      this.number = Math.max(this.number!, change.number)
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
