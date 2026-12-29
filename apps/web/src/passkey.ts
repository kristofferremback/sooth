import { fromBase64Url, PieceBox } from "@sooth/crypto"
import type { Me, NewPasskey, Passkey } from "@sooth/protocol"
import { browserName } from "./browser-name"

/** With this a passkey always makes the same 32 secret bytes, which nobody gets without it. */
const PRF = { eval: { first: new TextEncoder().encode("sooth/passkey/v1") } }
/** The server never checks an answer: a passkey isn't for signing in. */
const challenge = () => crypto.getRandomValues(new Uint8Array(32))
const VERSION = 1

/** Someone closed the browser's window, or let it wait for too long. */
export const isCancelled = (error: unknown) => error instanceof DOMException && error.name === "NotAllowedError"
export const isAlreadyThere = (error: unknown) => error instanceof DOMException && error.name === "InvalidStateError"
/** The passkey is there, but it can't make a secret. */
export class UnfitPasskeyError extends Error {}

export async function canUsePasskeys(): Promise<boolean> {
  if (!("PublicKeyCredential" in window)) return false
  // Older browsers can't say. They find out by trying.
  const can = await PublicKeyCredential.getClientCapabilities?.().catch(() => null)
  return can?.["extension:prf"] !== false
}

export async function createPasskey(
  { id, email }: Me,
  recoveryKey: string,
  existing: Passkey[],
): Promise<NewPasskey> {
  const created = (await navigator.credentials.create({
    publicKey: {
      challenge: challenge(),
      rp: { name: "Sooth" },
      user: { id: new TextEncoder().encode(id), name: email, displayName: email },
      pubKeyCredParams: [-7, -257].map((alg) => ({ type: "public-key", alg })),
      excludeCredentials: existing.map(({ id }) => ({ type: "public-key", id: fromBase64Url(id) })),
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      extensions: { prf: PRF },
    },
  })) as PublicKeyCredential
  const { prf } = created.getClientExtensionResults()
  if (!prf?.enabled) throw new UnfitPasskeyError()
  // Some only make it when they are used.
  const secret = prf.results?.first ?? (await ask([created.id])).secret
  const box = await boxOf(secret)
  return { id: created.id, name: browserName(), lockedKey: await box.seal(created.id, VERSION, recoveryKey) }
}

/** Gives the recovery key. */
export async function openWithPasskey(passkeys: Passkey[]): Promise<string> {
  const { id, secret } = await ask(passkeys.map(({ id }) => id))
  const box = await boxOf(secret)
  return box.open(id, VERSION, passkeys.find((passkey) => passkey.id === id)!.lockedKey)
}

async function ask(ids: string[]): Promise<{ id: string; secret: BufferSource }> {
  const used = (await navigator.credentials.get({
    publicKey: {
      challenge: challenge(),
      allowCredentials: ids.map((id) => ({ type: "public-key", id: fromBase64Url(id) })),
      userVerification: "required",
      extensions: { prf: PRF },
    },
  })) as PublicKeyCredential
  const secret = used.getClientExtensionResults().prf?.results?.first
  if (!secret) throw new UnfitPasskeyError()
  return { id: used.id, secret }
}

const boxOf = (secret: BufferSource) =>
  PieceBox.fromSecret(new Uint8Array(ArrayBuffer.isView(secret) ? (secret.buffer as ArrayBuffer) : secret))
