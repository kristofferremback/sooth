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

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`

export function duration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000))
  if (seconds < 60) return count(seconds, "second")
  const minutes = Math.round(seconds / 60)
  return minutes < 60 ? count(minutes, "minute") : "1 hour"
}
