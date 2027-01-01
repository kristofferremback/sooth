import { readGatewayLink, type Gateway } from "@sooth/protocol"

const STORED = "sooth:gateway-link"

/**
 * The computer that the link to /app/connect is for. Signing in loses what is after the #, so this tab remembers it. That has
 * a secret in it, which leaves the address bar and the history.
 */
export function linkedGateway(): Gateway | null {
  if (location.hash) {
    sessionStorage.setItem(STORED, location.hash)
    history.replaceState(null, "", location.pathname)
  }
  return readGatewayLink(sessionStorage.getItem(STORED) ?? "")
}

export const forgetGatewayLink = () => sessionStorage.removeItem(STORED)
