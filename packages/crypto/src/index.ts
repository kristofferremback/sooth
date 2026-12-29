import { fromBase64Url } from "./base64"
import { PieceBox } from "./pieces"

export { fromBase64, fromBase64Url, toBase64 } from "./base64"
export { open, seal } from "./hpke"
export { createLinkKey, sealForLink, type LinkKey } from "./link"
export { PieceBox } from "./pieces"

const KEY_BYTES = 32

type Bytes = Uint8Array<ArrayBuffer>
const owned = (bytes: Uint8Array): Bytes => new Uint8Array(bytes)

export type RecordingPart = "audio" | "payload"
export function recordingAad(userId: string, recordingId: string, part: RecordingPart): Bytes {
  return owned(new TextEncoder().encode(`${userId}|${recordingId}|${part}`))
}

const PKCS8_X25519_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20,
])

/** Everything that the recovery key gives. */
export interface Identity {
  /** Opens takes, which the server seals with the public one. */
  privateKey: CryptoKey
  publicKey: Bytes
  /** For everything that the devices write themselves. */
  pieces: PieceBox
}

async function identityFromSecret(secret: Bytes): Promise<Identity> {
  const pkcs8 = new Uint8Array(PKCS8_X25519_PREFIX.length + KEY_BYTES)
  pkcs8.set(PKCS8_X25519_PREFIX, 0)
  pkcs8.set(secret, PKCS8_X25519_PREFIX.length)
  const extractable = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "X25519" }, true, ["deriveBits"])
  const jwk = await crypto.subtle.exportKey("jwk", extractable)
  const publicKey = fromBase64Url(jwk.x!)
  const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "X25519" }, false, ["deriveBits"])
  return { privateKey, publicKey, pieces: await PieceBox.fromSecret(secret) }
}

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
const CHECKSUM_BYTES = 3

async function checksum(secret: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", owned(secret))).subarray(0, CHECKSUM_BYTES)
}

/** The recovery key is the private key itself: 32 bytes and a 3-byte checksum in Crockford base32, in groups of 4. */
export async function createRecoveryKey(): Promise<string> {
  const secret = crypto.getRandomValues(new Uint8Array(KEY_BYTES))
  const bytes = new Uint8Array(KEY_BYTES + CHECKSUM_BYTES)
  bytes.set(secret, 0)
  bytes.set(await checksum(secret), KEY_BYTES)
  let text = ""
  let buffer = 0
  let bits = 0
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      text += ALPHABET[(buffer >> bits) & 31]
    }
    buffer &= (1 << bits) - 1
  }
  return text.match(/.{4}/g)!.join("-")
}

export class InvalidRecoveryKeyError extends Error {
  constructor() {
    super("That isn't a valid recovery key. Check for missing or mistyped characters.")
  }
}

/** Without the groups. */
export const RECOVERY_KEY_LENGTH = ((KEY_BYTES + CHECKSUM_BYTES) * 8) / 5

/** Undoes what copying and typing do to a key: line breaks, other groups, small letters and lookalikes. */
export function normalizeRecoveryKey(typed: string): string {
  return typed.toUpperCase().replace(/[\s-]/g, "").replaceAll("O", "0").replace(/[IL]/g, "1")
}

export async function identityFromRecoveryKey(recoveryKey: string): Promise<Identity> {
  const text = normalizeRecoveryKey(recoveryKey)
  if (text.length !== RECOVERY_KEY_LENGTH) throw new InvalidRecoveryKeyError()
  const bytes = new Uint8Array(KEY_BYTES + CHECKSUM_BYTES)
  let buffer = 0
  let bits = 0
  let at = 0
  for (const char of text) {
    const value = ALPHABET.indexOf(char)
    if (value < 0) throw new InvalidRecoveryKeyError()
    buffer = (buffer << 5) | value
    bits += 5
    if (bits >= 8) {
      bits -= 8
      bytes[at++] = (buffer >> bits) & 255
    }
    buffer &= (1 << bits) - 1
  }
  const secret = bytes.slice(0, KEY_BYTES)
  const expected = await checksum(secret)
  if (!expected.every((byte, i) => byte === bytes[KEY_BYTES + i])) throw new InvalidRecoveryKeyError()
  return identityFromSecret(secret)
}
