import type { ServerWebSocket } from "bun"
import { liveRequestSchema, type Change, type LiveMessage } from "@sooth/protocol"

/** As many as fit in one message without holding up the others. */
const BATCH = 100

export interface LiveSocketData {
  kind: "live"
  userId: string
  /** Null for a browser. */
  deviceId: string | null
  /** It has everything, so new changes can go to it as they come. */
  caughtUp: boolean
  heartbeat: Timer | undefined
}
type Socket = ServerWebSocket<LiveSocketData>

/** Tells the open apps and pages of an account what changes, while it changes. */
export class LiveSockets {
  private readonly open = new Set<Socket>()

  constructor(
    /** In order, and at most as many as asked for. */
    private readonly changesAfter: (userId: string, number: number, limit: number) => Change[],
    private readonly aliveMs: number,
  ) {}

  readonly handler = {
    open: (ws: Socket) => {
      this.open.add(ws)
      ws.data.heartbeat = setInterval(() => send(ws, { type: "alive" }), this.aliveMs)
    },
    message: (ws: Socket, data: string | Buffer) => {
      const request = liveRequestSchema.safeParse(parse(data))
      if (!request.success) return ws.close(1008)
      const changes = this.changesAfter(ws.data.userId, request.data.after, BATCH + 1)
      const more = changes.length > BATCH
      // Nothing can change in between: from here on `publish` has the next one.
      ws.data.caughtUp = !more
      send(ws, { type: "changes", changes: changes.slice(0, BATCH), more })
    },
    close: (ws: Socket) => {
      clearInterval(ws.data.heartbeat)
      this.open.delete(ws)
    },
  }

  publish = (userId: string, change: Change): void => {
    for (const ws of this.open) {
      if (ws.data.userId === userId && ws.data.caughtUp) send(ws, { type: "changes", changes: [change], more: false })
    }
  }

  /** One device, or every browser of the account, as they can't be told apart. Those still signed in come back. */
  signedOut(userId: string, deviceId: string | null): void {
    for (const ws of this.open) {
      if (ws.data.userId === userId && ws.data.deviceId === deviceId) ws.close(1008)
    }
  }

  /** The account is gone. */
  deleted(userId: string): void {
    for (const ws of this.open) if (ws.data.userId === userId) ws.close(1008)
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
