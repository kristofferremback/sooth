import type { ServerWebSocket } from "bun"
import {
  clientMessageSchema,
  decodeFrame,
  DEFAULT_SETTINGS,
  tellsVoicesApart,
  type ClientMessage,
  type ServerMessage,
  type StartMessage,
  type TakeErrorCode,
} from "@sooth/protocol"
import { cleanupOptions, TakeCleanup, type CleanupService } from "./cleanup"
import type { Store } from "./db"
import { describeError, type Log } from "./log"
import type { Recordings } from "./recordings"
import { Take, type TakeClient } from "./take"
import type { Timing } from "./timing"
import type { FindUpstream } from "./transcription"
import type { Usage } from "./usage"
import { findUser } from "./users"

const MAX_LIVE_TAKES = 3
const REFUSALS = {
  free_hour_used: "You’ve used this month’s free hour",
  free_budget_used: "This server has given away all it can this month",
}

export interface TakeSocketData {
  kind: "take"
  userId: string
  take: Take | null
  client: TakeClient | null
  heartbeat: Timer | undefined
}
type Socket = ServerWebSocket<TakeSocketData>

export interface TakeSocketDeps {
  store: Store
  recordings: Recordings
  findUpstream: FindUpstream
  cleanupService: Omit<CleanupService, "meter" | "allowed">
  usage: Usage
  timing: Timing
  log: Log
}

export class TakeSockets {
  private readonly users = new Map<string, Map<string, Take>>()
  closing = false

  constructor(private readonly deps: TakeSocketDeps) {}

  readonly handler = {
    open: (ws: Socket) => {
      const alive = JSON.stringify({ type: "alive" } satisfies ServerMessage)
      ws.data.heartbeat = setInterval(() => ws.send(alive), this.deps.timing.aliveMs)
    },
    message: (ws: Socket, data: string | Buffer) => {
      try {
        this.receive(ws, data)
      } catch (error) {
        this.deps.log("take_message_failed", describeError(error))
        ws.close(1011)
      }
    },
    close: ({ data: { take, client, heartbeat } }: Socket) => {
      clearInterval(heartbeat)
      if (take && client) take.detach(client)
    },
  }

  /** Sends recording takes to the next server and waits for finished ones to be saved. */
  async shutdown(): Promise<void> {
    this.closing = true
    const takes = [...this.users.values()].flatMap((byId) => [...byId.values()])
    for (const take of takes) if (take.phase === "recording") take.abandon()
    await Promise.race([Promise.all(takes.map((take) => take.idle)), Bun.sleep(this.deps.timing.shutdownMs)])
  }

  /** The account is gone, and with it whatever of these gets saved in the meantime. */
  deleted(userId: string): void {
    for (const take of this.users.get(userId)?.values() ?? []) take.cancel()
  }

  private receive(ws: Socket, data: string | Buffer): void {
    const { take, client } = ws.data
    if (take && client && !take.isClient(client)) return
    if (typeof data !== "string") {
      const frame = decodeFrame(data)
      if (!take || !frame) return refuse(ws, "bad_message", "Expected an audio frame after start")
      if (!take.receive(frame.offset, frame.audio)) refuse(ws, "audio_gap", "Audio is missing before this frame")
      return
    }
    const message = parseMessage(data)
    if (!message) return refuse(ws, "bad_message", "Unknown or invalid message")
    if (message.type === "start") {
      if (take) return refuse(ws, "bad_message", "This connection already has a take")
      return this.start(ws, message)
    }
    if (!take) return refuse(ws, "bad_message", "Send start first")
    if (message.type === "finish") return take.finish(message.bytes)
    take.cancel()
    ws.close()
  }

  private start(ws: Socket, message: StartMessage): void {
    if (this.closing) return ws.close(1012)
    const { userId } = ws.data
    const takes = this.users.get(userId) ?? new Map<string, Take>()
    let take = takes.get(message.takeId)
    if (!take) {
      const live = [...takes.values()].filter((other) => other.phase !== "done").length
      if (live >= MAX_LIVE_TAKES) {
        return refuse(ws, "too_many_takes", `Only ${MAX_LIVE_TAKES} dictations can run at once`)
      }
      const created = this.create(ws, message, () => {
        if (takes.get(message.takeId) === created) takes.delete(message.takeId)
        if (!takes.size) this.users.delete(userId)
      })
      if (!created) return
      take = created
      takes.set(message.takeId, take)
      this.users.set(userId, takes)
    }
    ws.data.take = take
    ws.data.client = { send: (reply) => void ws.send(JSON.stringify(reply)), close: () => ws.close() }
    take.attach(ws.data.client)
  }

  private create(ws: Socket, message: StartMessage, onGone: () => void): Take | null {
    const { store, recordings, findUpstream, cleanupService, usage, timing, log } = this.deps
    const user = findUser(store, ws.data.userId)!
    const settings = { ...DEFAULT_SETTINGS, ...message.settings }
    if (message.save && !user.publicKey) {
      refuse(ws, "no_public_key", "Sign in on the web once to create your recovery key")
      return null
    }
    const refusal = usage.refusal(user, message.takeId)
    if (refusal) {
      refuse(ws, refusal, REFUSALS[refusal])
      return null
    }
    const { context, phrases } = message
    const meter = usage.meter(user.id, message.takeId)
    const onlyMyVoice = settings.onlyMyVoice && tellsVoicesApart(settings.transcriptionModel)
    const terms = [...settings.words, ...context.terms]
    const upstream = findUpstream(settings.transcriptionModel, { terms, tellVoicesApart: onlyMyVoice, meter })
    if (!upstream) {
      refuse(ws, "transcription_unavailable", `This server isn't set up for ${settings.transcriptionModel}`)
      return null
    }
    return new Take(
      {
        id: message.takeId,
        userId: user.id,
        settings,
        context,
        onlyMyVoice,
        publicKey: message.save ? user.publicKey : null,
      },
      {
        upstream,
        cleanup: new TakeCleanup(
          { ...cleanupService, meter, allowed: () => usage.mayTidyUp(user) },
          cleanupOptions(settings),
          { words: settings.words, mishearings: settings.mishearings, phrases, context },
          timing,
        ),
        save: (finished) => recordings.save(finished),
        discard: (userId, id) => recordings.remove(userId, id),
        onGone,
        timing,
        log,
      },
    )
  }
}

function parseMessage(data: string): ClientMessage | null {
  try {
    return clientMessageSchema.parse(JSON.parse(data))
  } catch {
    return null
  }
}

function refuse(ws: Socket, code: TakeErrorCode, message: string): void {
  ws.send(JSON.stringify({ type: "error", code, message }))
  ws.close()
}
