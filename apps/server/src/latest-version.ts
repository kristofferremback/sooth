import { SOURCE_URL } from "@sooth/protocol"
import { describeError, type Log } from "./log"

export const LATEST_RELEASE_URL = `${SOURCE_URL}/releases/latest`

const KEEP_MS = 10 * 60_000
const TIMEOUT_MS = 5_000

/**
 * The version of the newest release, or null when there is none or GitHub doesn't say. The apps ask here, so that GitHub
 * doesn't see who uses them.
 */
export function createLatestVersion(url: string, log: Log): () => Promise<string | null> {
  let kept: { version: Promise<string | null>; until: number } | null = null
  const ask = async () => {
    try {
      // The page sends whoever opens it to the release's own, which has the version in its address. Unlike GitHub's API it
      // has no limit that others on the same address could use up.
      const page = await fetch(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) })
      const address = page.headers.get("location")
      if (!address) throw new Error(`GitHub answered with ${page.status}`)
      return /\/tag\/v(\d+\.\d+\.\d+)$/.exec(address)?.[1] ?? null
    } catch (error) {
      log("latest_version_failed", describeError(error))
      return null
    }
  }
  return () => {
    if (!kept || kept.until < Date.now()) kept = { version: ask(), until: Date.now() + KEEP_MS }
    return kept.version
  }
}
