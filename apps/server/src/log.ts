/**
 * Fields are lengths, ids, codes and durations. Never put transcript, context, tokens or provider messages in them. What
 * a device reports about itself keeps to the same.
 */
export type LogFields = Record<string, string | number | boolean | null | undefined>
export type Log = (event: string, fields?: LogFields) => void

export const consoleLog: Log = (event, fields) => {
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }))
}

/** Error messages can quote what was being parsed or sent, so only the type, code and location are logged. */
export function describeError(error: unknown): LogFields {
  if (!(error instanceof Error)) return { error: typeof error }
  const at = error.stack?.split("\n").filter((line) => line.startsWith("    at ")).slice(0, 3)
  const code = "code" in error ? String(error.code) : undefined
  return { error: error.name, code, at: at?.map((line) => line.trim()).join(" < ") }
}
