import type { ServerWebSocket } from "bun"
import { BYTES_PER_MS } from "@sooth/protocol"

export const WORD_MS = 100
/** How loud the user is, and the TV. */
export const [LOUD, QUIET] = [8_000, 1_000]

export const ONLY_MY_VOICE = { transcriptionModel: "soniox/stt-rt-v6", onlyMyVoice: true } as const

/** A hum of this height, or silence for 0. */
export function hum(height: number, ms = WORD_MS): Uint8Array {
  const samples = new Int16Array((ms * BYTES_PER_MS) / 2)
  return new Uint8Array(samples.map((_, i) => (i % 40 < 20 ? height : -height)).buffer)
}

/** Speaks Soniox's protocol: every loud 100 ms is a word of the user, every quiet one a word of the TV. */
export class TwoVoices {
  readonly openings: Record<string, unknown>[] = []
  private readonly server = Bun.serve<{ at: number; words: number }>({
    port: 0,
    fetch: (req, server) => void server.upgrade(req, { data: { at: 0, words: 0 } }),
    websocket: { message: (ws, data) => this.hear(ws, data) },
  })
  /** For a server that asks this one. */
  readonly deps = { providers: { soniox: { url: `ws://localhost:${this.server.port}`, maxSpeed: 1000 } } }
  readonly env = { SONIOX_API_KEY: "soniox-secret" }

  private hear(ws: ServerWebSocket<{ at: number; words: number }>, data: string | Buffer): void {
    const say = (message: object) => void ws.send(JSON.stringify(message))
    if (data === "") return say({ tokens: [], finished: true })
    if (typeof data === "string") {
      this.openings.push(JSON.parse(data))
      return
    }
    const height = Math.abs(data.readInt16LE(0))
    const start = ws.data.at++ * WORD_MS
    if (height) {
      const text = ` ${height === LOUD ? "mine" : "tv"}${++ws.data.words}`
      const speaker = height === LOUD ? "2" : "1"
      say({ tokens: [{ text, is_final: true, start_ms: start, end_ms: start + WORD_MS, speaker }] })
    } else {
      say({ tokens: [{ text: "<end>", is_final: true }] })
    }
  }

  stop(): void {
    void this.server.stop(true)
  }
}
