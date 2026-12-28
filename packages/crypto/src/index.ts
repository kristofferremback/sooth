import { Aes256Gcm, CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from "@hpke/core"

/**
 * HPKE base mode (RFC 9180) with X25519, HKDF-SHA256 and AES-256-GCM. A sealed blob is the 32-byte
 * encapsulated key followed by the ciphertext. Anyone with the public key can seal; only the
 * recovery key opens. `aad` binds a blob to where it belongs, so one cannot be swapped for another.
 */
const suite = new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() })
const ENCAPSULATED_KEY_BYTES = 32
const KEY_BYTES = 32
const INFO = new TextEncoder().encode("sooth/v1")

type Bytes = Uint8Array<ArrayBuffer>
const owned = (bytes: Uint8Array): Bytes => new Uint8Array(bytes)

export type RecordingPart = "audio" | "payload"
export function recordingAad(userId: string, recordingId: string, part: RecordingPart): Bytes {
  return owned(new TextEncoder().encode(`${userId}|${recordingId}|${part}`))
}

export async function seal(publicKey: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Promise<Bytes> {
  const recipientPublicKey = await suite.kem.deserializePublicKey(owned(publicKey).buffer)
  const { enc, ct } = await suite.seal({ recipientPublicKey, info: INFO }, owned(plaintext), owned(aad))
  const sealed = new Uint8Array(enc.byteLength + ct.byteLength)
  sealed.set(new Uint8Array(enc), 0)
  sealed.set(new Uint8Array(ct), enc.byteLength)
  return sealed
}

export async function open(privateKey: CryptoKey, sealed: Uint8Array, aad: Uint8Array): Promise<Bytes> {
  const enc = owned(sealed.subarray(0, ENCAPSULATED_KEY_BYTES))
  const ct = owned(sealed.subarray(ENCAPSULATED_KEY_BYTES))
  return new Uint8Array(await suite.open({ recipientKey: privateKey, enc, info: INFO }, ct, owned(aad)))
}

const PKCS8_X25519_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20,
])

export interface Identity {
  /** Not extractable, so a browser can keep it in IndexedDB without exposing it to scripts. */
  privateKey: CryptoKey
  publicKey: Bytes
}

async function identityFromSecret(secret: Uint8Array): Promise<Identity> {
  const pkcs8 = new Uint8Array(PKCS8_X25519_PREFIX.length + KEY_BYTES)
  pkcs8.set(PKCS8_X25519_PREFIX, 0)
  pkcs8.set(secret, PKCS8_X25519_PREFIX.length)
  const extractable = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "X25519" }, true, ["deriveBits"])
  const jwk = await crypto.subtle.exportKey("jwk", extractable)
  const publicKey = fromBase64(jwk.x!.replaceAll("-", "+").replaceAll("_", "/"))
  const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "X25519" }, false, ["deriveBits"])
  return { privateKey, publicKey }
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
  const secret = bytes.subarray(0, KEY_BYTES)
  const expected = await checksum(secret)
  if (!expected.every((byte, i) => byte === bytes[KEY_BYTES + i])) throw new InvalidRecoveryKeyError()
  return identityFromSecret(secret)
}

export function toBase64(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function fromBase64(text: string): Bytes {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}
