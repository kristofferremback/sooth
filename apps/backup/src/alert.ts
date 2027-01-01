import { describeError, type Log } from "@sooth/server/log"

const MINUTE = 60_000
/** Far longer than it takes. While one hangs, no other starts. */
const LONGEST_MS = 5 * MINUTE
/** Every ten minutes would be too often, so only the first run of an hour tells. */
const FIRST_MINUTES = 10

const TIMEOUT = "timeout"
const ON_PURPOSE = "If that's on purpose, run the backup once with `accept`."
const REASONS: Record<string, string> = {
  another_database: `This isn't the database that the backup is of. ${ON_PURPOSE}`,
  no_accounts: `The database has no accounts any more, so the last backup stays as it is. ${ON_PURPOSE}`,
  keys_missing: "Something in the database has no key, so nobody could read it in a backup.",
  incomplete: "The newest backup doesn't have everything that it should.",
  pg_restore_failed: "The newest backup can't be restored.",
  [TIMEOUT]: "It took too long.",
}

class TimeoutError extends Error {
  readonly code = TIMEOUT
}

interface Options {
  /** Takes what Slack's incoming webhooks take. */
  alertUrl?: string
  log: Log
  now?: Date
  waitMs?: number
  longestMs?: number
}

/** Gives whether it worked. Tells at `alertUrl` when it didn't and trying again after a minute doesn't help. */
export async function runOrTell(job: () => Promise<void>, options: Options): Promise<boolean> {
  const { alertUrl, log, now = new Date(), waitMs = MINUTE, longestMs = LONGEST_MS } = options
  let failure = await failureOf(job, longestMs)
  if (!failure) return true
  log("backup_failed", failure)
  if (!alertUrl || now.getUTCMinutes() >= FIRST_MINUTES) return false
  // One that hangs isn't gone, and a second would get in its way.
  if (failure.code !== TIMEOUT) {
    await Bun.sleep(waitMs)
    failure = await failureOf(job, longestMs)
    if (!failure) return true
    log("backup_failed", failure)
  }
  const code = String(failure.code ?? failure.error)
  try {
    await tell(alertUrl, `*Sooth's backup isn't working.* ${REASONS[code] ?? `It stopped with \`${code}\`.`}`)
    log("told")
  } catch (error) {
    log("telling_failed", describeError(error))
  }
  return false
}

async function tell(alertUrl: string, text: string): Promise<void> {
  const res = await fetch(alertUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) throw Object.assign(new Error("Not accepted"), { code: res.status })
}

async function failureOf(job: () => Promise<void>, longestMs: number) {
  const { promise: tooLong, reject } = Promise.withResolvers<never>()
  const timer = setTimeout(() => reject(new TimeoutError()), longestMs)
  try {
    await Promise.race([job(), tooLong])
    return null
  } catch (error) {
    return describeError(error)
  } finally {
    clearTimeout(timer)
  }
}
