import type { Database } from "bun:sqlite"
import { fromBase64, toBase64 } from "@sooth/crypto"
import type { Device, DeviceAnswer, DevicePoll, DeviceRequest, DeviceStart, RequestKind } from "@sooth/protocol"
import { HttpError } from "./http"
import { hashSecret, newId, newSecret, randomCode } from "./ids"

const REQUEST_MS = 10 * 60 * 1000

export function startDeviceRequest(
  db: Database,
  baseUrl: string,
  { name, kind }: { name: string; kind: RequestKind },
  /** The only account that may answer. Null for a device, which gets the account of whoever does. */
  userId: string | null,
  pollMs: number,
): DeviceStart {
  const deviceCode = newSecret()
  const code = randomCode(8)
  const userCode = `${code.slice(0, 4)}-${code.slice(4)}`
  const expiresAt = Date.now() + REQUEST_MS
  db.query("DELETE FROM device_requests WHERE expires_at <= ?").run(Date.now())
  db.query(
    "INSERT INTO device_requests (device_code_hash, user_code, name, kind, user_id, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(hashSecret(deviceCode), userCode, name, kind, userId, expiresAt)
  return { deviceCode, userCode, approveUrl: `${baseUrl}/device?code=${userCode}`, expiresAt, pollMs }
}

/** Accepts a code as people type it: any case, without the dash, and with O, I or L for 0 and 1. */
function normalizeUserCode(typed: string): string {
  const code = typed.toUpperCase().replace(/[\s-]/g, "").replaceAll("O", "0").replace(/[IL]/g, "1")
  return `${code.slice(0, 4)}-${code.slice(4)}`
}

export function findDeviceRequest(db: Database, userId: string, typedCode: string): DeviceRequest | null {
  return db
    .query<DeviceRequest, [string, string, number]>(
      `SELECT user_code AS userCode, name, kind FROM device_requests
       WHERE user_code = ? AND ifnull(user_id, ?) = ?2 AND status = 'pending' AND expires_at > ?`,
    )
    .get(normalizeUserCode(typedCode), userId, Date.now())
}

/** False when there is no such request. */
export function answerDeviceRequest(db: Database, userId: string, answer: DeviceAnswer): boolean {
  const request = findDeviceRequest(db, userId, answer.userCode)
  if (!request) return false
  const { allow, sealedKey } = answer
  if (allow && request.kind === "browser" && !sealedKey) {
    throw new HttpError(400, "bad_request", "A browser can only be given the recovery key")
  }
  db.query("UPDATE device_requests SET status = ?, user_id = ?, sealed_key = ? WHERE user_code = ?").run(
    allow ? "approved" : "denied",
    userId,
    allow && sealedKey ? fromBase64(sealedKey) : null,
    request.userCode,
  )
  return true
}

interface RequestRow {
  name: string
  kind: RequestKind
  status: string
  user_id: string
  sealed_key: Uint8Array | null
  email: string
  public_key: Uint8Array | null
}

/** Approval is consumed by the poll that sees it, so the token is returned exactly once. */
export function pollDeviceRequest(db: Database, deviceCode: string): DevicePoll {
  return db.transaction((): DevicePoll => {
    const hash = hashSecret(deviceCode)
    const request = db
      .query<RequestRow, [string, number]>(
        `SELECT name, kind, status, user_id, sealed_key, email, public_key
         FROM device_requests LEFT JOIN users ON users.id = user_id
         WHERE device_code_hash = ? AND expires_at > ?`,
      )
      .get(hash, Date.now())
    if (!request) return { status: "expired" }
    if (request.status === "pending") return { status: "pending" }
    db.query("DELETE FROM device_requests WHERE device_code_hash = ?").run(hash)
    if (request.status === "denied") return { status: "denied" }
    const sealedKey = request.sealed_key && toBase64(request.sealed_key)
    if (request.kind === "browser") return { status: "unlocked", sealedKey: sealedKey! }
    const token = `sooth_${newSecret()}`
    db.query("INSERT INTO devices (id, user_id, name, kind, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
      newId("dev"),
      request.user_id,
      request.name,
      request.kind,
      hashSecret(token),
      Date.now(),
    )
    return {
      status: "approved",
      token,
      userId: request.user_id,
      email: request.email,
      publicKey: request.public_key && toBase64(request.public_key),
      sealedKey,
    }
  })()
}

export function listDevices(db: Database, userId: string, currentId: string | null): Device[] {
  return db
    .query<Omit<Device, "current">, [string]>(
      `SELECT id, name, kind, created_at AS createdAt, last_used_at AS lastUsedAt FROM devices
       WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC`,
    )
    .all(userId)
    .map((device) => ({ ...device, current: device.id === currentId }))
}

export function revokeDevice(db: Database, userId: string, id: string): boolean {
  return (
    db
      .query("UPDATE devices SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL")
      .run(Date.now(), id, userId).changes > 0
  )
}
