import type { Waiting } from "@sooth/protocol"
import type { Store } from "./db"
import { newId } from "./ids"

/** Once for each address. It stays until someone invites it or takes it off. */
export function joinWaitlist(store: Store, email: string): void {
  const { db, keys } = store
  db.transaction(() => {
    if (listWaiting(store).some((waiting) => waiting.email === email)) return
    const id = newId("wait")
    keys.create(id)
    db.query("INSERT INTO waitlist (id, email, created_at) VALUES (?, ?, ?)").run(
      id,
      keys.lockText(id, email),
      Date.now(),
    )
  })()
}

/** Whoever waited longest comes first. */
export function listWaiting({ db, keys }: Store): Waiting[] {
  return db
    .query<{ id: string; email: string; created_at: number }, []>("SELECT * FROM waitlist ORDER BY created_at")
    .all()
    .map(({ id, email, created_at }) => ({ id, email: keys.unlockText(id, email), createdAt: created_at }))
}

export function leaveWaitlist(store: Store, who: { id: string } | { email: string }): boolean {
  const { db, keys } = store
  const waiting = listWaiting(store).find(({ id, email }) => ("id" in who ? id === who.id : email === who.email))
  if (!waiting) return false
  db.query("DELETE FROM waitlist WHERE id = ?").run(waiting.id)
  keys.destroy(waiting.id)
  return true
}
