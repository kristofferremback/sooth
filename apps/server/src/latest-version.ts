import { SOURCE_URL, type LatestVersion } from "@sooth/protocol"
import { describeError, type Log } from "./log"

export const LATEST_RELEASE_URL = `${SOURCE_URL}/releases/latest`

const KEEP_MS = 10 * 60_000
const TIMEOUT_MS = 5_000
const NONE: LatestVersion = { version: null, url: null }

/**
 * The newest release, or null when there is none or GitHub doesn't say. The apps ask here, so that GitHub
 * doesn't see who uses them.
 */
export function createLatestVersion(url: string, log: Log): () => Promise<LatestVersion> {
  let kept: { version: Promise<LatestVersion>; until: number } | null = null
  const ask = async (): Promise<LatestVersion> => {
    try {
      // The page sends whoever opens it to the release's own, which has the version in its address. Unlike GitHub's API it
      // has no limit that others on the same address could use up.
      const page = await fetch(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) })
      const address = page.headers.get("location")
      if (!address) throw new Error(`GitHub answered with ${page.status}`)
      const version = /\/tag\/v(\d+\.\d+\.\d+)$/.exec(address)?.[1]
      if (!version) return NONE
      return { version, url: new URL(`${address.replace("/tag/", "/download/")}/sooth.zip`, url).href }
    } catch (error) {
      log("latest_version_failed", describeError(error))
      return NONE
    }
  }
  return () => {
    if (!kept || kept.until < Date.now()) kept = { version: ask(), until: Date.now() + KEEP_MS }
    return kept.version
  }
}
