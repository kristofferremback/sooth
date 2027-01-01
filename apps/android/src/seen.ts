import type { KeptAccount } from "@sooth/client/live-account"
import type { Device, Me } from "@sooth/protocol"
import { AppState } from "react-native"
import type { Account } from "./account"
import NativeSooth from "./NativeSooth"

/** Another one where what is kept looks different. */
const FORMAT = 1
const SOON_MS = 2_000

/** What the screens showed last. */
interface Seen {
  format: typeof FORMAT
  me: Me
  devices: Device[]
  /** Null without the recovery key. */
  live: KeptAccount | null
}

/** Null when there is nothing to go on from. */
export async function readSeen(): Promise<Seen | null> {
  const kept = await NativeSooth.getSeen()
  const seen = kept && (JSON.parse(kept) as Seen)
  return seen && seen.format === FORMAT ? seen : null
}

/** From here on what is shown is kept, until the function that this returns is called. */
export function keepSeen({ api, me, devices, live }: Account): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const keep = async () => {
    clearTimeout(timer)
    timer = undefined
    const seen: Seen = { format: FORMAT, me, devices, live: live && live.keep() }
    // Then the next start shows what was kept before.
    await NativeSooth.setSeen(api.token!, JSON.stringify(seen)).catch(() => {})
  }
  const keepSoon = () => void (timer ??= setTimeout(keep, SOON_MS))
  keepSoon()
  const stops = [live?.settings.subscribe(keepSoon), live?.takes.subscribe(keepSoon)]
  // Android stops the timers of an app that nobody looks at.
  const leaves = AppState.addEventListener("change", (state) => state !== "active" && timer && void keep())
  return () => {
    clearTimeout(timer)
    for (const stop of stops) stop?.()
    leaves.remove()
  }
}
