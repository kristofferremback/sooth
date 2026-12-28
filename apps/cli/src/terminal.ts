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

export async function askHidden(question: string): Promise<string> {
  const { stdin, stderr } = process
  stderr.write(question)
  stdin.setRawMode(true)
  stdin.setEncoding("utf8")
  const answer = Promise.withResolvers<string>()
  let typed = ""
  const read = (chunk: string) => {
    for (const char of chunk) {
      if (char === "\r" || char === "\n" || char === "\x04") return answer.resolve(typed)
      if (char === "\x03") return answer.reject(new CliError("Cancelled.", "cancelled"))
      if (char === "\x7f" || char === "\b") typed = typed.slice(0, -1)
      else typed += char
    }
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
