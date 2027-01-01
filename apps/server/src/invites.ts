import type { Invite } from "@sooth/protocol"
import { takeTurns, type Db, type Sql } from "./db"
import { newId } from "./ids"
import { createKey, destroyKey, lockText, unlockText } from "./keys"
import { leaveWaitlist } from "./waitlist"

const INVITE_MS = 7 * 24 * 60 * 60 * 1000

/** Part of the account that made it, so that it goes with that. */
const keyId = (createdBy: string, token: string) => `${createdBy}/${token}`

export async function createInvite(sql: Sql, baseUrl: string, createdBy: string, email: string): Promise<Invite> {
  const token = newId("inv")
  const createdAt = Date.now()
  const expiresAt = createdAt + INVITE_MS
  await sql.begin(async (tx) => {
    await takeTurns(tx, "addresses")
    await dropInvites(tx, email)
    await leaveWaitlist(tx, { email })
    const key = await createKey(tx, keyId(createdBy, token), createdBy)
    await tx`
      INSERT INTO invites (token, email, created_by, created_at, expires_at)
      VALUES (${token}, ${lockText(key, email)}, ${createdBy}, ${createdAt}, ${expiresAt})`
  })
  return { token, url: inviteUrl(baseUrl, token), email, createdAt, expiresAt }
}

export async function listInvites(db: Db, baseUrl: string): Promise<Invite[]> {
  return (await readInvites(db))
    .filter(({ expiresAt }) => expiresAt > Date.now())
    .map((invite) => ({ ...invite, url: inviteUrl(baseUrl, invite.token) }))
}

export function deleteInvite(sql: Sql, token: string): Promise<boolean> {
  return sql.begin((tx) => drop(tx, token))
}

/** Removes the invites of this address, and all that expired. True when it had one that was still good. */
export async function dropInvites(tx: Db, email: string): Promise<boolean> {
  let invited = false
  for (const invite of await readInvites(tx)) {
    const good = invite.expiresAt > Date.now()
    if (good && invite.email !== email) continue
    invited ||= good
    await drop(tx, invite.token)
  }
  return invited
}

/** The newest first. */
async function readInvites(db: Db): Promise<Omit<Invite, "url">[]> {
  const rows = await db<(Omit<Invite, "url"> & { key: Uint8Array })[]>`
    SELECT token, email, invites.created_at AS "createdAt", expires_at AS "expiresAt", key
    FROM invites JOIN keys ON keys.id = created_by || '/' || token ORDER BY invites.created_at DESC`
  return rows.map(({ key, email, ...invite }) => ({ ...invite, email: unlockText(key, email) }))
}

/** False when there is no such invite. */
async function drop(tx: Db, token: string): Promise<boolean> {
  const [invite] = await tx<{ created_by: string }[]>`DELETE FROM invites WHERE token = ${token} RETURNING created_by`
  if (invite) await destroyKey(tx, keyId(invite.created_by, token))
  return invite !== undefined
}

function inviteUrl(baseUrl: string, token: string): string {
  return `${baseUrl}/invite/${token}`
}
