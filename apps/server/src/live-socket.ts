import type { ServerWebSocket } from "bun"
import { liveRequestSchema, type Change, type LiveMessage } from "@sooth/protocol"
import { describeError, type Log } from "./log"

/** As many as fit in one message without holding up the others. */
const BATCH = 100

export interface LiveSocketData {
  kind: "live"
  userId: string
  /** Null for a browser. */
  deviceId: string | null
  /** The number that it asked to get everything after, until that is being looked up. */
  asked: number | null
  /** The number of the last change that it has. Null until it has all there was, as it asks for the rest itself. */
  has: number | null
  /** Something changed since the last time it was looked up. */
  changed: boolean
  /** It is being looked up. */
  busy: boolean
  heartbeat: Timer | undefined
}
type Socket = ServerWebSocket<LiveSocketData>

export const newLiveSocket = (userId: string, deviceId: string | null): LiveSocketData => ({
  kind: "live",
  userId,
  deviceId,
  asked: null,
  has: null,
  changed: false,
  busy: false,
  heartbeat: undefined,
})

/** Tells the open apps and pages of an account what changes, while it changes. */
export class LiveSockets {
  private readonly open = new Set<Socket>()

  constructor(
    /** In order, and at most as many as asked for. */
    private readonly changesAfter: (userId: string, number: number, limit: number) => Promise<Change[]>,
    private readonly isSignedIn: (userId: string, deviceId: string | null) => Promise<boolean>,
    private readonly aliveMs: number,
    private readonly log: Log,
  ) {}

  readonly handler = {
    open: (ws: Socket) => {
      this.open.add(ws)
      ws.data.heartbeat = setInterval(() => send(ws, { type: "alive" }), this.aliveMs)
    },
    message: (ws: Socket, data: string | Buffer) => {
      const request = liveRequestSchema.safeParse(parse(data))
      if (!request.success) return ws.close(1008)
      ws.data.asked = request.data.after
      void this.tell(ws)
    },
    close: (ws: Socket) => {
      clearInterval(ws.data.heartbeat)
      this.open.delete(ws)
    },
  }

  changed(userId: string): void {
    for (const ws of this.of(userId)) {
      ws.data.changed = true
      void this.tell(ws)
    }
  }

  /** One at a time for each, or it could get an older change after a newer one. */
  private async tell(ws: Socket): Promise<void> {
    const { data } = ws
    if (data.busy) return
    data.busy = true
    try {
      for (;;) {
        const { asked } = data
        const after = asked ?? (data.changed ? data.has : null)
        if (after === null || !this.open.has(ws)) return
        data.asked = null
        data.changed = false
        // That may have ended while it connected, before there was anything to close.
        if (asked !== null && !(await this.isSignedIn(data.userId, data.deviceId))) return ws.close(1008)
        const changes = await this.changesAfter(data.userId, after, BATCH + 1)
        const more = changes.length > BATCH
        data.has = more ? null : (changes.at(-1)?.number ?? after)
        // Asking is always answered. Otherwise it may have had the change with the one before.
        if (asked !== null || changes.length) {
          send(ws, { type: "changes", changes: changes.slice(0, BATCH), more })
        }
      }
    } catch (error) {
      this.log("live_failed", describeError(error))
      ws.close(1011)
    } finally {
      data.busy = false
    }
  }

  /** One device, or every browser of the account, as they can't be told apart. Those still signed in come back. */
  signedOut(userId: string, deviceId: string | null): void {
    for (const ws of this.of(userId)) if (ws.data.deviceId === deviceId) ws.close(1008)
  }

  /** The account is gone. */
  deleted(userId: string): void {
    for (const ws of this.of(userId)) ws.close(1008)
  }

  /** They come back, and get what they missed if they are still signed in. */
  reconnect(): void {
    for (const ws of this.open) ws.close(1012)
  }

  private of(userId: string): Socket[] {
    return [...this.open].filter((ws) => ws.data.userId === userId)
  }
}

const send = (ws: Socket, message: LiveMessage) => void ws.send(JSON.stringify(message))

function parse(data: string | Buffer): unknown {
  try {
    return JSON.parse(String(data))
  } catch {
    return null
  }
}
