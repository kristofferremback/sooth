import { normalizeRecoveryKey, RECOVERY_KEY_LENGTH } from "@sooth/crypto"
import { CliError } from "./command"

const color = (code: number) => (text: string) =>
  process.stdout.isTTY && !process.env.NO_COLOR ? `\x1b[${code}m${text}\x1b[0m` : text
export const red = color(31)
export const green = color(32)
export const bold = color(1)

let liveLine = false

/** Progress and prompts go to stderr, so stdout holds only the outcome. */
export function progress(message: string): void {
  clearLive()
  process.stderr.write(`${message}\n`)
}

/** Shows the end of `text` on one line that the next one replaces. Only on a terminal. */
export function showLive(text: string): void {
  if (!process.stderr.isTTY) return
  const width = (process.stderr.columns || 80) - 1
  process.stderr.write(`\r\x1b[K${text.slice(-width)}`)
  liveLine = true
}

export function clearLive(): void {
  if (liveLine) process.stderr.write("\r\x1b[K")
  liveLine = false
}

export function formatTime(ms: number): string {
  return new Date(ms).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" })
}

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

/** Reads on over line breaks until the key is complete, because a key may be copied as several lines. */
export async function askRecoveryKey(): Promise<string> {
  const { stdin, stderr } = process
  stdin.setRawMode(true)
  stderr.write("Recovery key (hidden): ")
  stdin.setEncoding("utf8")
  const answer = Promise.withResolvers<string>()
  let typed = ""
  const read = (chunk: string) => {
    for (const char of chunk) {
      if (char === "\x04") return answer.resolve(typed)
      if (char === "\x03") return answer.reject(new CliError("Cancelled.", "cancelled"))
      if (char === "\r" || char === "\n") {
        const { length } = normalizeRecoveryKey(typed)
        if (!length || length >= RECOVERY_KEY_LENGTH) return answer.resolve(typed)
      } else if (char === "\x7f" || char === "\b") typed = typed.slice(0, -1)
      else typed += char
    }
    if (!/[\r\n]$/.test(chunk)) return
    const { length } = normalizeRecoveryKey(typed)
    stderr.write(`\n${length} of ${RECOVERY_KEY_LENGTH} characters so far. Add the rest, or press Ctrl-C to stop: `)
  }
  stdin.on("data", read)
  try {
    return await answer.promise
  } finally {
    stdin.off("data", read)
    stdin.setRawMode(false)
    stdin.pause()
    stderr.write("\n")
  }
}
