import type { Database } from "bun:sqlite"
import type { Invite } from "@sooth/protocol"
import { newId } from "./ids"

const INVITE_MS = 7 * 24 * 60 * 60 * 1000

export function createInvite(db: Database, baseUrl: string, createdBy: string, email: string): Invite {
  const token = newId("inv")
  const createdAt = Date.now()
  const expiresAt = createdAt + INVITE_MS
  db.transaction(() => {
    db.query("DELETE FROM invites WHERE email = ? AND accepted_at IS NULL").run(email)
    db.query("INSERT INTO invites (token, email, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)").run(
      token,
      email,
      createdBy,
      createdAt,
      expiresAt,
    )
  })()
  return { token, url: inviteUrl(baseUrl, token), email, createdAt, expiresAt }
}

export function listInvites(db: Database, baseUrl: string): Invite[] {
  return db
    .query<Omit<Invite, "url">, [number]>(
      `SELECT token, email, created_at AS createdAt, expires_at AS expiresAt FROM invites
       WHERE accepted_at IS NULL AND expires_at > ? ORDER BY created_at DESC`,
    )
    .all(Date.now())
    .map((invite) => ({ ...invite, url: inviteUrl(baseUrl, invite.token) }))
}

export function deleteInvite(db: Database, token: string): boolean {
  return db.query("DELETE FROM invites WHERE token = ? AND accepted_at IS NULL").run(token).changes > 0
}

function inviteUrl(baseUrl: string, token: string): string {
  return `${baseUrl}/invite/${token}`
}
