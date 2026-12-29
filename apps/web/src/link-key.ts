import { readLinkKey } from "@sooth/protocol"

const STORED = "sooth:link-key"

/**
 * The public key in the link that let someone get to /device with this code. Signing in with Google loses what is after
 * the #, so this tab remembers it.
 */
export function linkKeyFor(code: string | null): string | null {
  if (!code) return null
  const inLink = readLinkKey(location.hash)
  if (inLink) sessionStorage.setItem(STORED, `${code} ${inLink}`)
  const [forCode, linkKey] = (sessionStorage.getItem(STORED) ?? "").split(" ")
  return forCode === code ? linkKey! : null
}

export const forgetLinkKey = () => sessionStorage.removeItem(STORED)
