import { fromBase64, toBase64 } from "./base64"

/**
 * What the account's devices write for each other: AES-256-GCM with a key made from the recovery key, so every device
 * has the same one and the server has none. A sealed piece is a 12-byte nonce followed by the ciphertext. Its id and
 * version are authenticated with it, so the server can't put one in the place of another.
 */
const NONCE_BYTES = 12
const ID_BYTES = 16
const LENGTH_BYTES = 4
/** Every piece is filled up to this or a doubling of it, so that its size says next to nothing about what is in it. */
const SMALLEST_BYTES = 256

type Bytes = Uint8Array<ArrayBuffer>
const encode = (text: string): Bytes => new Uint8Array(new TextEncoder().encode(text))

export class PieceBox {
  private constructor(
    private readonly contentKey: CryptoKey,
    private readonly idKey: CryptoKey,
  ) {}

  static async fromSecret(secret: Bytes): Promise<PieceBox> {
    const master = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"])
    const derive = (info: string, type: AesKeyGenParams | HmacKeyGenParams, uses: KeyUsage[]) => {
      const from = { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: encode(info) }
      return crypto.subtle.deriveKey(from, master, type, false, uses)
    }
    return new PieceBox(
      await derive("sooth/pieces/v1/content", { name: "AES-GCM", length: 256 }, ["encrypt", "decrypt"]),
      await derive("sooth/pieces/v1/id", { name: "HMAC", hash: "SHA-256", length: 256 }, ["sign"]),
    )
  }

  /** Always the same for the same name, and says nothing about it to anyone without the key. */
  async idOf(name: string): Promise<string> {
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", this.idKey, encode(name)))
    return toBase64(mac.subarray(0, ID_BYTES)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")
  }

  async seal(id: string, version: number, text: string): Promise<string> {
    const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES))
    const sealed = await crypto.subtle.encrypt(gcm(nonce, id, version), this.contentKey, pad(encode(text)))
    const bytes = new Uint8Array(NONCE_BYTES + sealed.byteLength)
    bytes.set(nonce, 0)
    bytes.set(new Uint8Array(sealed), NONCE_BYTES)
    return toBase64(bytes)
  }

  /** Rejects when it isn't this version of this piece of this account. */
  async open(id: string, version: number, sealed: string): Promise<string> {
    const bytes = fromBase64(sealed)
    const algorithm = gcm(bytes.subarray(0, NONCE_BYTES), id, version)
    const padded = await crypto.subtle.decrypt(algorithm, this.contentKey, bytes.subarray(NONCE_BYTES))
    const length = new DataView(padded).getUint32(0)
    return new TextDecoder().decode(new Uint8Array(padded, LENGTH_BYTES, length))
  }
}

const gcm = (iv: Bytes, id: string, version: number): AesGcmParams => ({
  name: "AES-GCM",
  iv,
  additionalData: encode(`${id}|${version}`),
})

function pad(text: Bytes): Bytes {
  let size = SMALLEST_BYTES
  while (size < LENGTH_BYTES + text.length) size *= 2
  const padded = new Uint8Array(size)
  new DataView(padded.buffer).setUint32(0, text.length)
  padded.set(text, LENGTH_BYTES)
  return padded
}
