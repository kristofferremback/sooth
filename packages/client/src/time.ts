// Made anew every time, because a formatter keeps the time zone it was made in, and a phone's app lives long.
const format = (options: Intl.DateTimeFormatOptions) => (ms: number) =>
  new Intl.DateTimeFormat("en-GB", options).format(ms)

export const clock = format({ hour: "2-digit", minute: "2-digit" })
const weekday = format({ weekday: "long" })
const date = format({ day: "numeric", month: "long" })
const dateWithYear = format({ day: "numeric", month: "long", year: "numeric" })

function daysAgo(ms: number): number {
  const midnight = (time: number) => new Date(time).setHours(0, 0, 0, 0)
  // Rounded because a day is 23 or 25 hours when the clocks change.
  return Math.round((midnight(Date.now()) - midnight(ms)) / 86_400_000)
}

export function day(ms: number): string {
  const ago = daysAgo(ms)
  if (ago === 0) return "Today"
  if (ago === 1) return "Yesterday"
  if (ago > 0 && ago < 7) return weekday(ms)
  return new Date(ms).getFullYear() === new Date().getFullYear() ? date(ms) : dateWithYear(ms)
}

/** For the middle of a sentence. */
export function when(ms: number): string {
  const ago = daysAgo(ms)
  return ago === 0 || ago === 1 ? `${day(ms).toLowerCase()} at ${clock(ms)}` : `on ${day(ms)}`
}

/** The calendar month here, as `2026-12`. */
export function monthOf(ms: number): string {
  const at = new Date(ms)
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}`
}
/** From its first moment until just before the next one's. */
export function monthPeriod(month: string): { from: number; to: number } {
  const [year, number] = month.split("-").map(Number) as [number, number]
  return { from: new Date(year, number - 1).getTime(), to: new Date(year, number).getTime() }
}
export const monthName = format({ month: "long", year: "numeric" })

export const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`

const wholeSeconds = (ms: number) => Math.max(1, Math.round(ms / 1000))

/** `12s`, `2m 50s` or `1h 4m`. */
export function shortDuration(ms: number): string {
  const seconds = wholeSeconds(ms)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const [amount, unit, rest, restUnit] =
    minutes < 60 ? [minutes, "m", seconds % 60, "s"] : [Math.floor(minutes / 60), "h", minutes % 60, "m"]
  return `${amount}${unit}` + (rest ? ` ${rest}${restUnit}` : "")
}

export function duration(ms: number): string {
  const seconds = wholeSeconds(ms)
  if (seconds < 60) return count(seconds, "second")
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return count(minutes, "minute")
  const rest = minutes % 60
  return count(Math.floor(minutes / 60), "hour") + (rest ? ` ${count(rest, "minute")}` : "")
}
