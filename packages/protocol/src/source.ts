export const SOURCE_URL = "https://github.com/kristofferremback/sooth"

/** Of the newest release that is finished, by the file's name. */
export const downloadUrl = (file: string) => `${SOURCE_URL}/releases/latest/download/${file}`

/** What is new in a version. The phone and the desktop app each have their own. */
export const releaseUrl = (tag: string) => `${SOURCE_URL}/releases/tag/${tag}`

export interface SourceVersion {
  short: string
  url: string
}

/** The code that a build was made from. Null when that isn't known, or when it had changes that aren't in the repository. */
export function sourceVersion(commit: string): SourceVersion | null {
  if (!/^[0-9a-f]{40}$/.test(commit)) return null
  return { short: commit.slice(0, 7), url: `${SOURCE_URL}/tree/${commit}` }
}
