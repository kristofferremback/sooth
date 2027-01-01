import {
  FREE_MONTHLY_MS,
  MAX_TAKE_MS,
  OWN_MODEL,
  type FreeAllowance,
  type PersonUsage,
  type TakeErrorCode,
  type UsageLine,
} from "@sooth/protocol"
import type { Db, Sql } from "./db"
import { HttpError } from "./http"
import { describeError, type Log } from "./log"
import { findUser, lockUser, type User } from "./users"

/** One request to a provider, or one connection to it. */
export type Use =
  | { kind: "speech"; model: UsageLine["model"]; audioMs: number; costUsd: number }
  | { kind: "tidyUp"; model: UsageLine["model"]; inputTokens: number; outputTokens: number; costUsd: number }
export type Meter = (use: Use) => void

/** Tidying up a free hour costs far less, unless someone tries to make it expensive. */
const FREE_PERSON_USD = 2

/** Nobody talks for longer than this. What someone's own models wrote costs nothing but the room for it. */
const OWN_DAILY_MS = 24 * 60 * 60_000
/** Even the shortest recording may take some room. */
const OWN_LEAST_MS = 60_000

/** What everyone costs. It has no content, and stays when a recording or an account is deleted. */
export class Usage {
  constructor(
    private readonly sql: Sql,
    private readonly freeMonthlyUsd: number,
    private readonly log: Log,
  ) {}

  meter(userId: string, takeId: string): Meter {
    return (use) => {
      // Nobody should wait for this, or lose what they said because it couldn't be counted.
      count(this.sql, userId, takeId, use).catch((error: unknown) =>
        this.log("usage_failed", { takeId, ...describeError(error) }),
      )
    }
  }

  /** Null for someone without a limit. Months are in UTC, so that travelling doesn't start a new one. */
  async allowance({ id, unlimited }: User): Promise<FreeAllowance | null> {
    if (unlimited) return null
    const { from, to } = thisMonth()
    const [used] = await this.sql<{ ms: number }[]>`
      SELECT coalesce(sum(audio_ms), 0)::bigint AS ms FROM usage
      WHERE user_id = ${id} AND created_at >= ${from} AND model != ${OWN_MODEL.id}`
    return { usedMs: used!.ms, limitMs: FREE_MONTHLY_MS, renewsAt: to }
  }

  /** Why this account can't start this take, if it can't. */
  async refusal(user: User, takeId: string): Promise<Extract<TakeErrorCode, `free_${string}`> | null> {
    const allowance = await this.allowance(user)
    if (!allowance || (await this.isGoingOn(user, takeId))) return null
    if (allowance.usedMs >= allowance.limitMs) return "free_hour_used"
    return (await this.freeIsUsedUp()) ? "free_budget_used" : null
  }

  /**
   * Counts a recording that someone's own models wrote, before it is saved, so that many at once don't pass together.
   * Throws when there is no room for it. The function that this returns takes it back.
   */
  async countOwn(userId: string, takeId: string, durationMs: number): Promise<() => Promise<void>> {
    const row = await this.sql.begin(async (tx) => {
      await lockUser(tx, userId)
      const [used] = await tx<{ ms: number }[]>`
        SELECT coalesce(sum(greatest(audio_ms, ${OWN_LEAST_MS})), 0)::bigint AS ms FROM usage
        WHERE user_id = ${userId} AND created_at >= ${Date.now() - OWN_DAILY_MS} AND model = ${OWN_MODEL.id}`
      if (used!.ms + Math.max(durationMs, OWN_LEAST_MS) > OWN_DAILY_MS)
        throw new HttpError(429, "too_much", "That is more than a day of audio in a day")
      return count(tx, userId, takeId, { kind: "speech", model: OWN_MODEL.id, audioMs: durationMs, costUsd: 0 })
    })
    return async () => void (await this.sql`DELETE FROM usage WHERE id = ${row}`)
  }

  async mayTidyUp({ id, unlimited }: User): Promise<boolean> {
    if (unlimited) return true
    try {
      const [cost] = await this.sql<{ usd: number }[]>`
        SELECT coalesce(sum(cost_usd), 0) AS usd FROM usage WHERE user_id = ${id} AND created_at >= ${thisMonth().from}`
      return cost!.usd < FREE_PERSON_USD && !(await this.freeIsUsedUp())
    } catch (error) {
      // They still get what they said, as they said it.
      this.log("usage_failed", describeError(error))
      return false
    }
  }

  /**
   * This take was allowed to start, and comes back after the server restarted or gave up waiting for it. What someone's
   * own models wrote was never asked about, so it says nothing.
   */
  private async isGoingOn({ id }: User, takeId: string): Promise<boolean> {
    const [last] = await this.sql<{ takeId: string }[]>`
      SELECT take_id AS "takeId" FROM usage
      WHERE user_id = ${id} AND kind = 'speech' AND model != ${OWN_MODEL.id} ORDER BY id DESC LIMIT 1`
    if (last?.takeId !== takeId) return false
    const [heard] = await this.sql<{ ms: number }[]>`
      SELECT sum(audio_ms)::bigint AS ms FROM usage WHERE user_id = ${id} AND take_id = ${takeId}`
    // Or one take could go on forever.
    return heard!.ms < MAX_TAKE_MS
  }

  /** Everyone without an invite has together cost what this server gives away in a month. */
  private async freeIsUsedUp(): Promise<boolean> {
    const [cost] = await this.sql<{ usd: number }[]>`
      SELECT coalesce(sum(cost_usd), 0) AS usd FROM usage WHERE free AND created_at >= ${thisMonth().from}`
    return cost!.usd >= this.freeMonthlyUsd
  }

  /** From `from` until just before `to`, for one user or for everyone who used something. Those who cost most first. */
  async between(from: number, to: number, userId: string | null): Promise<PersonUsage[]> {
    const rows = await this.sql<(UsageLine & { user_id: string | null })[]>`
      SELECT user_id, kind, model, count(DISTINCT take_id) AS takes, sum(audio_ms)::bigint AS "audioMs",
        sum(input_tokens)::bigint AS "inputTokens", sum(output_tokens)::bigint AS "outputTokens",
        sum(cost_usd) AS "costUsd"
      FROM usage WHERE created_at >= ${from} AND created_at < ${to} ${userId ? this.sql`AND user_id = ${userId}` : this.sql``}
      GROUP BY user_id, kind, model ORDER BY kind, "costUsd" DESC`
    const people = await Promise.all(
      [...Map.groupBy(rows, ({ user_id }) => user_id)].map(async ([id, own]) => ({
        // Theirs may have been deleted since.
        email: (id && (await findUser(this.sql, id))?.email) || null,
        lines: own.map(({ user_id: _, ...line }) => line),
      })),
    )
    const cost = ({ lines }: PersonUsage) => lines.reduce((sum, { costUsd }) => sum + costUsd, 0)
    return people.sort((a, b) => cost(b) - cost(a))
  }
}

/** Gives the id of the row. */
async function count(db: Db, userId: string, takeId: string, use: Use): Promise<number> {
  const { audioMs, inputTokens, outputTokens } = { audioMs: 0, inputTokens: 0, outputTokens: 0, ...use }
  // The account may have been deleted since.
  const [row] = await db<{ id: number }[]>`
    INSERT INTO usage (user_id, free, take_id, created_at, kind, model, audio_ms, input_tokens, output_tokens, cost_usd)
    SELECT users.id, coalesce(NOT unlimited, true), ${takeId}, ${Date.now()}, ${use.kind}, ${use.model},
      ${Math.round(audioMs)}, ${inputTokens}, ${outputTokens}, ${use.costUsd}
    FROM (SELECT ${userId} AS id) AS wanted LEFT JOIN users ON users.id = wanted.id
    RETURNING id`
  return row!.id
}

function thisMonth(): { from: number; to: number } {
  const now = new Date()
  const start = (month: number) => Date.UTC(now.getUTCFullYear(), month)
  return { from: start(now.getUTCMonth()), to: start(now.getUTCMonth() + 1) }
}
