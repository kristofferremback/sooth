/**
 * A device or browser without the recovery key adds a one-time public key to the link that lets it in. An unlocked
 * browser that opens the link locks the recovery key with it. After the #, so that no browser ever sends it to the
 * server, which could otherwise put its own in the place of it.
 */
const FRAGMENT = "#key="

export const withLinkKey = (url: string, linkKey: string) => url + FRAGMENT + linkKey
/** From what `location.hash` has. */
export const readLinkKey = (hash: string) => hash.match(/^#key=([\w-]{43})$/)?.[1] ?? null
