import { createLinkKey, identityFromRecoveryKey, toBase64, type Identity } from "@sooth/crypto"
import { withLinkKey, type DeviceKind } from "@sooth/protocol"
import { ApiRequestError, type Api } from "./api"
import type { AccountKeys } from "./live-account"
import { openRecording, sealPayload } from "./recordings"

export class LinkError extends Error {
  constructor(readonly code: "denied" | "expired" | "cancelled") {
    super(code)
  }
}

interface LinkOptions {
  /** Shown to whoever approves it. */
  name: string
  kind: DeviceKind
  /** Whether to ask for the recovery key too, which an unlocked browser gives. */
  wantsKey: boolean
  /** Someone has to open the link, and check that the page there shows the same code. */
  show(url: string, code: string): void
  signal?: AbortSignal
}

export interface LinkedDevice {
  token: string
  email: string
  /** Null when it wasn't wanted, or the browser didn't have it. */
  recoveryKey: string | null
}

/** Signs a device in from a browser on any device. Rejects with a `LinkError` when nobody lets it in. */
export async function linkDevice(api: Api, { name, kind, wantsKey, show, signal }: LinkOptions): Promise<LinkedDevice> {
  const linkKey = wantsKey ? await createLinkKey() : null
  const { deviceCode, userCode, approveUrl, expiresAt, pollMs } = await api.startDevice(name.slice(0, 80), kind)
  if (signal?.aborted) throw new LinkError("cancelled")
  show(linkKey ? withLinkKey(approveUrl, linkKey.publicKey) : approveUrl, userCode)
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, pollMs))
    if (signal?.aborted) throw new LinkError("cancelled")
    const poll = await api.pollDevice(deviceCode).catch((error: unknown) => {
      if (error instanceof ApiRequestError && error.status === null && Date.now() < expiresAt) return null
      throw error
    })
    if (poll?.status === "approved") {
      const { token, email, sealedKey } = poll
      return { token, email, recoveryKey: linkKey && sealedKey ? await linkKey.open(sealedKey) : null }
    }
    if (poll?.status === "denied" || poll?.status === "expired") throw new LinkError(poll.status)
  }
}

/** Null when it is another account's key. Rejects with `InvalidRecoveryKeyError` when it is nobody's. */
export async function unlockAccount(publicKey: string | null, recoveryKey: string): Promise<Identity | null> {
  const identity = await identityFromRecoveryKey(recoveryKey)
  return toBase64(identity.publicKey) === publicKey ? identity : null
}

export const accountKeys = (userId: string, { pieces, privateKey, publicKey }: Identity): AccountKeys => ({
  pieces,
  sealTo: { userId, publicKey: toBase64(publicKey) },
  openTake: (sealed) => openRecording(privateKey, userId, sealed),
  sealTake: (id, payload) => sealPayload(publicKey, userId, id, payload),
})
