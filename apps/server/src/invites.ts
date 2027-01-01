import type { Invite } from "@sooth/protocol"
import type { Store } from "./db"
import { newId } from "./ids"
import { leaveWaitlist } from "./waitlist"

const INVITE_MS = 7 * 24 * 60 * 60 * 1000

interface InviteRow {
  token: string
  email: string
  created_by: string
  created_at: number
  expires_at: number
}
/** Part of the account that made it, so that it goes with that. */
const keyId = ({ created_by, token }: Pick<InviteRow, "created_by" | "token">) => `${created_by}/${token}`

export function createInvite(store: Store, baseUrl: string, createdBy: string, email: string): Invite {
  const { db, keys } = store
  const token = newId("inv")
  const createdAt = Date.now()
  const expiresAt = createdAt + INVITE_MS
  const key = keyId({ created_by: createdBy, token })
  db.transaction(() => {
    dropInvites(store, email)
    leaveWaitlist(store, { email })
    keys.create(key)
    db.query("INSERT INTO invites (token, email, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)").run(
      token,
      keys.lockText(key, email),
      createdBy,
      createdAt,
      expiresAt,
    )
  })()
  return { token, url: inviteUrl(baseUrl, token), email, createdAt, expiresAt }
}

export function listInvites(store: Store, baseUrl: string): Invite[] {
  return readInvites(store)
    .filter(({ expiresAt }) => expiresAt > Date.now())
    .map(({ row: _, ...invite }) => ({ ...invite, url: inviteUrl(baseUrl, invite.token) }))
}

export function deleteInvite(store: Store, token: string): boolean {
  const invite = readInvites(store).find((invite) => invite.token === token)
  if (invite) drop(store, invite.row)
  return invite !== undefined
}

/** Removes the invites of this address, and all that expired. True when it had one that was still good. */
export function dropInvites(store: Store, email: string): boolean {
  let invited = false
  for (const invite of readInvites(store)) {
    const good = invite.expiresAt > Date.now()
    if (good && invite.email !== email) continue
    invited ||= good
    drop(store, invite.row)
  }
  return invited
}

/** The newest first. */
function readInvites({ db, keys }: Store): (Omit<Invite, "url"> & { row: InviteRow })[] {
  return db
    .query<InviteRow, []>("SELECT * FROM invites ORDER BY created_at DESC")
    .all()
    .map((row) => ({
      token: row.token,
      email: keys.unlockText(keyId(row), row.email),
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      row,
    }))
}

function drop({ db, keys }: Store, row: InviteRow): void {
  db.query("DELETE FROM invites WHERE token = ?").run(row.token)
  keys.destroy(keyId(row))
}

function inviteUrl(baseUrl: string, token: string): string {
  return `${baseUrl}/invite/${token}`
}
