import { GatewayApi, type Reach } from "@sooth/client/gateway"
import NativeSooth from "./NativeSooth"

/** By way of Kotlin, as `fetch` can't trust a gateway's own certificate. */
export const reach: Reach = (gateway) =>
  new GatewayApi(gateway, {
    async fetch(url, { method, headers, body }) {
      const { authorization } = headers as { authorization: string }
      const answer = await NativeSooth.askGateway(
        gateway.certificate,
        method!,
        url,
        authorization,
        (body as string) ?? null,
      )
      if (!answer) throw new Error(`Couldn't reach ${gateway.name}`)
      return new Response(answer.body, { status: answer.status })
    },
    openSocket() {
      throw new Error("Takes are Kotlin's")
    },
  })
