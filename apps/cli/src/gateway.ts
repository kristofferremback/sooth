import type { Socket } from "bun"
import { GatewayApi, type Reach } from "@sooth/client/gateway"
import { toPem } from "@sooth/protocol"

/** Trusts the gateway's own certificate and no other, when it has one. */
export const reach: Reach = (gateway) => {
  const { certificate } = gateway
  if (!certificate) return new GatewayApi(gateway)
  const expected = Buffer.from(certificate, "base64")
  const isExpected = (raw: Buffer) => raw.equals(expected)
  const tls = {
    ca: toPem(certificate),
    // Bun goes on trusting everyone else's besides, so this has to be exact.
    checkServerIdentity: (_: string, { raw }: { raw: Buffer }) =>
      isExpected(raw) ? undefined : new Error("That is another certificate"),
  }
  return new GatewayApi(gateway, {
    fetch: (url, init) => fetch(url, { ...init, tls }),
    openSocket: (url, headers) => openPinned(new URL(url), headers, isExpected),
  })
}

interface Side {
  peer: Socket<Side> | null
  /** It is known who is there. */
  trusted: boolean
  /** What came before that. */
  early: Buffer[]
  /** What this side doesn't take yet. */
  waiting: Buffer[]
}

/**
 * Bun's WebSocket doesn't say whose certificate it got, but its plain connections do. So this one goes to a port of this
 * program, and from there to the gateway once that has shown the right one. Nothing is sent before.
 */
function openPinned(url: URL, headers: Record<string, string>, isExpected: (raw: Buffer) => boolean): WebSocket {
  const listener = Bun.listen<Side>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      ...FORWARD,
      open(near) {
        listener.stop()
        near.data = { peer: null, trusted: false, early: [], waiting: [] }
        Bun.connect<Side>({
          hostname: url.hostname.replace(/^\[|\]$/g, ""),
          port: Number(url.port || 443),
          tls: { rejectUnauthorized: false },
          data: { peer: near, trusted: true, early: [], waiting: [] },
          socket: {
            ...FORWARD,
            open(far) {
              near.data.peer = far
              if (near.readyState <= 0) far.terminate()
            },
            handshake(far) {
              // It is also told of one that failed, which has none.
              const shown: { raw: Buffer } | undefined = far.getPeerCertificate()
              if (!shown || !isExpected(shown.raw)) return near.terminate()
              near.data.trusted = true
              for (const data of near.data.early.splice(0)) write(far, data)
            },
          },
        }).catch(() => near.terminate())
      },
    },
  })
  const Pinned = WebSocket as unknown as new (url: string, options: object) => WebSocket
  return new Pinned(`ws://127.0.0.1:${listener.port}${url.pathname}`, { headers })
}

const FORWARD = {
  data({ data: { peer, trusted, early } }: Socket<Side>, data: Buffer) {
    if (peer && trusted) write(peer, data)
    else early.push(Buffer.from(data))
  },
  drain(socket: Socket<Side>) {
    for (const data of socket.data.waiting.splice(0)) write(socket, data)
  },
  close({ data: { peer, trusted } }: Socket<Side>) {
    if (trusted) peer?.end()
    else peer?.terminate()
  },
}

function write(to: Socket<Side>, data: Buffer): void {
  const { waiting } = to.data
  const written = waiting.length ? 0 : Math.max(to.write(data), 0)
  if (written < data.length) waiting.push(Buffer.from(data.subarray(written)))
}
