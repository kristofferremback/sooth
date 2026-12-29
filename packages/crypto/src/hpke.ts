import { Aes256Gcm, CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from "@hpke/core"

/**
 * HPKE base mode (RFC 9180) with X25519, HKDF-SHA256 and AES-256-GCM. A sealed blob is the 32-byte
 * encapsulated key followed by the ciphertext. Anyone with the public key can seal; only the
 * recovery key opens. `aad` binds a blob to where it belongs, so one cannot be swapped for another.
 */
const suite = new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() })
const ENCAPSULATED_KEY_BYTES = 32
const INFO = new TextEncoder().encode("sooth/v1")

type Bytes = Uint8Array<ArrayBuffer>
const owned = (bytes: Uint8Array): Bytes => new Uint8Array(bytes)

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
