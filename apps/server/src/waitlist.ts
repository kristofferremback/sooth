import type { Waiting } from "@sooth/protocol"
import type { Db } from "./db"
import { newId } from "./ids"
import { createKey, destroyKey, lockText, unlockText } from "./keys"

/** Once for each address. It stays until someone invites it or takes it off. Only in turn with the addresses. */
export async function joinWaitlist(tx: Db, email: string): Promise<void> {
  if ((await listWaiting(tx)).some((waiting) => waiting.email === email)) return
  const id = newId("wait")
  const key = await createKey(tx, id, null)
  await tx`INSERT INTO waitlist (id, email, created_at) VALUES (${id}, ${lockText(key, email)}, ${Date.now()})`
}

/** Whoever waited longest comes first. */
export async function listWaiting(db: Db): Promise<Waiting[]> {
  const rows = await db<(Waiting & { key: Uint8Array })[]>`
    SELECT id, email, created_at AS "createdAt", key FROM waitlist JOIN keys USING (id) ORDER BY created_at`
  return rows.map(({ key, email, ...waiting }) => ({ ...waiting, email: unlockText(key, email) }))
}

export async function leaveWaitlist(tx: Db, who: { id: string } | { email: string }): Promise<boolean> {
  const waiting = (await listWaiting(tx)).find(({ id, email }) => ("id" in who ? id === who.id : email === who.email))
  if (!waiting) return false
  await tx`DELETE FROM waitlist WHERE id = ${waiting.id}`
  await destroyKey(tx, waiting.id)
  return true
}
