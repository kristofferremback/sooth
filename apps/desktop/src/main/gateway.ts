import { DIALER, type Dialer } from "@sooth/client"
import { GatewayApi, type Reach } from "@sooth/client/gateway"
import { toPem } from "@sooth/protocol"
import { Agent, fetch, WebSocket } from "undici"

/** One for each certificate, as it keeps connections open. */
const dialers = new Map<string, Dialer>()

/** Trusts the gateway's own certificate and no other, when it has one. Node's own `fetch` can't. */
export function dialerFor(certificate: string | null): Dialer {
  if (!certificate) return DIALER
  const known = dialers.get(certificate)
  if (known) return known
  const dispatcher = new Agent({ connect: { ca: toPem(certificate) } })
  const dialer = {
    fetch: (url: string, init: object) => fetch(url, { ...init, dispatcher }),
    openSocket: (url: string, headers: Record<string, string>) => new WebSocket(url, { headers, dispatcher }),
  } as unknown as Dialer
  dialers.set(certificate, dialer)
  return dialer
}

export const reach: Reach = (gateway) => new GatewayApi(gateway, dialerFor(gateway.certificate))
