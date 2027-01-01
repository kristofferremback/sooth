import { fromBase64, toBase64 } from "@sooth/crypto"
import type { Device, DeviceAnswer, DevicePoll, DeviceRequest, DeviceStart, RequestKind } from "@sooth/protocol"
import type { Db, Sql } from "./db"
import { HttpError } from "./http"
import { hashSecret, newId, newSecret, randomCode } from "./ids"
import { lockText, unlockText } from "./keys"
import { notify } from "./notices"
import { findUser, type User } from "./users"

const REQUEST_MS = 10 * 60 * 1000

export async function startDeviceRequest(
  db: Db,
  baseUrl: string,
  { name, kind }: { name: string; kind: RequestKind },
  /** The only account that may answer. Null for a device, which gets the account of whoever does. */
  userId: string | null,
  pollMs: number,
): Promise<DeviceStart> {
  const deviceCode = newSecret()
  const code = randomCode(8)
  const userCode = `${code.slice(0, 4)}-${code.slice(4)}`
  const expiresAt = Date.now() + REQUEST_MS
  await db`DELETE FROM device_requests WHERE expires_at <= ${Date.now()}`
  await db`
    INSERT INTO device_requests (device_code_hash, user_code, name, kind, user_id, expires_at)
    VALUES (${hashSecret(deviceCode)}, ${userCode}, ${name}, ${kind}, ${userId}, ${expiresAt})`
  return { deviceCode, userCode, approveUrl: `${baseUrl}/app/device?code=${userCode}`, expiresAt, pollMs }
}

/** Accepts a code as people type it: any case, without the dash, and with O, I or L for 0 and 1. */
function normalizeUserCode(typed: string): string {
  const code = typed.toUpperCase().replace(/[\s-]/g, "").replaceAll("O", "0").replace(/[IL]/g, "1")
  return `${code.slice(0, 4)}-${code.slice(4)}`
}

const openRequest = (db: Db, userId: string, typedCode: string) => db`
  user_code = ${normalizeUserCode(typedCode)} AND coalesce(user_id, ${userId}) = ${userId}
  AND status = 'pending' AND expires_at > ${Date.now()}`

export async function findDeviceRequest(db: Db, userId: string, typedCode: string): Promise<DeviceRequest | null> {
  const [request] = await db<DeviceRequest[]>`
    SELECT user_code AS "userCode", name, kind FROM device_requests WHERE ${openRequest(db, userId, typedCode)}`
  return request ?? null
}

/** False when there is no such request. */
export async function answerDeviceRequest(db: Db, userId: string, answer: DeviceAnswer): Promise<boolean> {
  const { userCode, allow, sealedKey } = answer
  const request = await findDeviceRequest(db, userId, userCode)
  if (!request) return false
  if (allow && request.kind === "browser" && !sealedKey) {
    throw new HttpError(400, "bad_request", "A browser can only be given the recovery key")
  }
  const { count } = await db`
    UPDATE device_requests SET status = ${allow ? "approved" : "denied"}, user_id = ${userId},
      sealed_key = ${allow && sealedKey ? fromBase64(sealedKey) : null}
    WHERE ${openRequest(db, userId, userCode)}`
  return count > 0
}

interface RequestRow {
  name: string
  kind: RequestKind
  status: string
  user_id: string
  sealed_key: Uint8Array | null
}

/** Approval is consumed by the poll that sees it, so the token is returned exactly once. */
export function pollDeviceRequest(sql: Sql, deviceCode: string): Promise<DevicePoll> {
  const hash = hashSecret(deviceCode)
  return sql.begin(async (tx): Promise<DevicePoll> => {
    const [request] = await tx<RequestRow[]>`
      DELETE FROM device_requests
      WHERE device_code_hash = ${hash} AND status != 'pending' AND expires_at > ${Date.now()}
      RETURNING name, kind, status, user_id, sealed_key`
    if (!request) {
      const { count } = await tx`
        SELECT 1 FROM device_requests WHERE device_code_hash = ${hash} AND expires_at > ${Date.now()}`
      return { status: count ? "pending" : "expired" }
    }
    if (request.status === "denied") return { status: "denied" }
    const sealedKey = request.sealed_key && toBase64(request.sealed_key)
    if (request.kind === "browser") return { status: "unlocked", sealedKey: sealedKey! }
    const user = await findUser(tx, request.user_id)
    if (!user) return { status: "expired" }
    const token = `sooth_${newSecret()}`
    await tx`
      INSERT INTO devices (id, user_id, name, kind, token_hash, created_at)
      VALUES (${newId("dev")}, ${user.id}, ${lockText(user.key, request.name)}, ${request.kind},
        ${hashSecret(token)}, ${Date.now()})`
    return {
      status: "approved",
      token,
      userId: user.id,
      email: user.email,
      publicKey: user.publicKey && toBase64(user.publicKey),
      sealedKey,
    }
  }) as Promise<DevicePoll>
}

export async function listDevices(db: Db, { id, key }: User, currentId: string | null): Promise<Device[]> {
  const devices = await db<Omit<Device, "current">[]>`
    SELECT id, name, kind, created_at AS "createdAt", last_used_at AS "lastUsedAt" FROM devices
    WHERE user_id = ${id} ORDER BY created_at DESC`
  return devices.map((device) => ({
    ...device,
    name: unlockText(key, device.name),
    current: device.id === currentId,
  }))
}

export function revokeDevice(sql: Sql, userId: string, id: string): Promise<boolean> {
  return sql.begin(async (tx) => {
    const { count } = await tx`DELETE FROM devices WHERE id = ${id} AND user_id = ${userId}`
    if (count) await notify(tx, { kind: "signedOut", userId, deviceId: id })
    return count > 0
  })
}
