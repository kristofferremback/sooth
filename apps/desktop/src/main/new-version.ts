import { Api } from "@sooth/client"
import { app, autoUpdater } from "electron"
import { log } from "./log"

const EVERY_MS = 4 * 60 * 60_000
/** When it couldn't ask, as when the computer has just started and isn't online yet. */
const AGAIN_MS = 5 * 60_000

/** Asks now and then whether something newer than `current` was released, and tells until `found` is done with it. */
export function watchForNewVersion(
  server: string,
  current: string,
  found: (version: string) => Promise<boolean>,
): void {
  const api = new Api(server, null)
  let known = current
  const look = async () => {
    const { version } = await api.latestVersion()
    if (!version || known.localeCompare(version, "en", { numeric: true }) >= 0) return
    if (await found(version)) known = version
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

/**
 * Lets macOS fetch the newest version, which takes this one's place as soon as Sooth quits. It only takes one that is
 * signed as this one is.
 */
export function prepareNewVersion(server: string): Promise<void> {
  return new Promise((resolve, reject) => {
    autoUpdater.once("update-downloaded", () => {
      // From here on Electron doesn't notice any more when the system or our install script asks Sooth to quit.
      process.on("SIGTERM", () => app.quit())
      resolve()
    })
    autoUpdater.on("error", reject)
    autoUpdater.setFeedURL({ url: new URL("/api/latest-version", server).href })
    autoUpdater.checkForUpdates()
  })
}
