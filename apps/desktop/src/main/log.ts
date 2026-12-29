/** What failed and the kind of error, never its message: that can have words or keys in it. */
export function log(what: string, error: unknown): void {
  const kind = error instanceof Error ? error.name : "unknown"
  const { code } = (error ?? {}) as { code?: unknown }
  console.error(`${what} failed: ${kind}${typeof code === "string" ? ` ${code}` : ""}`)
}
