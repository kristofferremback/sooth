import { Api } from "@sooth/client"
import { log } from "./log"

const EVERY_MS = 4 * 60 * 60_000
/** When it couldn't ask, as when the computer has just started and isn't online yet. */
const AGAIN_MS = 5 * 60_000

/** Asks now and then whether something newer than `current` was released, and tells about each such version once. */
export function watchForNewVersion(server: string, current: string, found: (version: string) => void): void {
  const api = new Api(server, null)
  let known = current
  const look = async () => {
    const { version } = await api.latestVersion()
    if (!version || known.localeCompare(version, "en", { numeric: true }) >= 0) return
    known = version
    found(version)
  }
  const keepLooking = async () => {
    let next = EVERY_MS
    await look().catch((error: unknown) => {
      log("Looking for a new version", error)
      next = AGAIN_MS
    })
    setTimeout(keepLooking, next)
  }
  void keepLooking()
}
