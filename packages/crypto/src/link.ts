import { fromBase64, fromBase64Url, toBase64, toBase64Url } from "./base64"
import { open, seal } from "./hpke"

const PURPOSE = new TextEncoder().encode("recovery key")

/** The one-time key of a device or browser that waits for the recovery key. packages/protocol/src/link.ts tells more. */
export interface LinkKey {
  /** For the link. */
  publicKey: string
  /** Gives the recovery key. Rejects when it was locked for another link. */
  open(sealedKey: string): Promise<string>
}

export async function createLinkKey(): Promise<LinkKey> {
  const pair = (await crypto.subtle.generateKey({ name: "X25519" }, false, ["deriveBits"])) as CryptoKeyPair
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))
  return {
    publicKey: toBase64Url(publicKey),
    open: async (sealedKey) =>
      new TextDecoder().decode(await open(pair.privateKey, fromBase64(sealedKey), PURPOSE)),
  }
}

/** `linkKey` is the public key in someone's link. */
export async function sealForLink(linkKey: string, recoveryKey: string): Promise<string> {
  return toBase64(await seal(fromBase64Url(linkKey), new TextEncoder().encode(recoveryKey), PURPOSE))
}
