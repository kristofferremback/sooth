import {
  FREE_MONTHLY_MS,
  MAX_TAKE_MS,
  OWN_MODEL,
  type FreeAllowance,
  type PersonUsage,
  type TakeErrorCode,
  type UsageLine,
} from "@sooth/protocol"
import type { Store } from "./db"
import { HttpError } from "./http"
import { describeError, type Log } from "./log"
import { findUser, type User } from "./users"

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
    private readonly store: Store,
    private readonly freeMonthlyUsd: number,
    private readonly log: Log,
  ) {}

  meter(userId: string, takeId: string): Meter {
    return (use) => {
      try {
        this.count(userId, takeId, use)
      } catch (error) {
        // Nobody should lose what they said because it couldn't be counted.
        this.log("usage_failed", { takeId, ...describeError(error) })
      }
    }
  }

  /** Gives the number of the row. */
  private count(userId: string, takeId: string, use: Use): number | bigint {
    const { audioMs, inputTokens, outputTokens } = { audioMs: 0, inputTokens: 0, outputTokens: 0, ...use }
    return this.store.db
      .query(
        // The account may have been deleted since.
        `INSERT INTO usage (user_id, free, take_id, created_at, kind, model, audio_ms, input_tokens, output_tokens,
           cost_usd)
         SELECT users.id, coalesce(NOT unlimited, 1), ?, ?, ?, ?, ?, ?, ?, ?
         FROM (SELECT ? AS id) AS wanted LEFT JOIN users ON users.id = wanted.id`,
      )
      .run(takeId, Date.now(), use.kind, use.model, Math.round(audioMs), inputTokens, outputTokens, use.costUsd, userId)
      .lastInsertRowid
  }

  /** Null for someone without a limit. Months are in UTC, so that travelling doesn't start a new one. */
  allowance({ id, unlimited }: User): FreeAllowance | null {
    if (unlimited) return null
    const { from, to } = thisMonth()
    const { usedMs } = this.store.db
      .query<{ usedMs: number }, [string, number]>(
        `SELECT coalesce(sum(audio_ms), 0) AS usedMs FROM usage
         WHERE user_id = ? AND created_at >= ? AND model != '${OWN_MODEL.id}'`,
      )
      .get(id, from)!
    return { usedMs, limitMs: FREE_MONTHLY_MS, renewsAt: to }
  }

  /** Why this account can't start this take, if it can't. */
  refusal(user: User, takeId: string): Extract<TakeErrorCode, `free_${string}`> | null {
    const allowance = this.allowance(user)
    if (!allowance || this.isGoingOn(user, takeId)) return null
    if (allowance.usedMs >= allowance.limitMs) return "free_hour_used"
    return this.freeIsUsedUp() ? "free_budget_used" : null
  }

  /**
   * Counts a recording that someone's own models wrote, before it is saved, so that many at once don't pass together.
   * Throws when there is no room for it. The function that this returns takes it back.
   */
  countOwn(userId: string, takeId: string, durationMs: number): () => void {
    const { db } = this.store
    const { usedMs } = db
      .query<{ usedMs: number }, [string, number]>(
        `SELECT coalesce(sum(max(audio_ms, ${OWN_LEAST_MS})), 0) AS usedMs FROM usage
         WHERE user_id = ? AND created_at >= ? AND model = '${OWN_MODEL.id}'`,
      )
      .get(userId, Date.now() - OWN_DAILY_MS)!
    if (usedMs + Math.max(durationMs, OWN_LEAST_MS) > OWN_DAILY_MS)
      throw new HttpError(429, "too_much", "That is more than a day of audio in a day")
    const row = this.count(userId, takeId, { kind: "speech", model: OWN_MODEL.id, audioMs: durationMs, costUsd: 0 })
    return () => void db.query("DELETE FROM usage WHERE id = ?").run(row)
  }

  mayTidyUp({ id, unlimited }: User): boolean {
    if (unlimited) return true
    const { costUsd } = this.store.db
      .query<{ costUsd: number }, [string, number]>(
        "SELECT coalesce(sum(cost_usd), 0) AS costUsd FROM usage WHERE user_id = ? AND created_at >= ?",
      )
      .get(id, thisMonth().from)!
    return costUsd < FREE_PERSON_USD && !this.freeIsUsedUp()
  }

  /**
   * This take was allowed to start, and comes back after the server restarted or gave up waiting for it. What someone's
   * own models wrote was never asked about, so it says nothing.
   */
  private isGoingOn({ id }: User, takeId: string): boolean {
    const last = this.store.db
      .query<{ takeId: string }, [string]>(
        `SELECT take_id AS takeId FROM usage WHERE user_id = ? AND kind = 'speech' AND model != '${OWN_MODEL.id}'
         ORDER BY id DESC LIMIT 1`,
      )
      .get(id)
    if (last?.takeId !== takeId) return false
    const { heardMs } = this.store.db
      .query<{ heardMs: number }, [string, string]>(
        "SELECT sum(audio_ms) AS heardMs FROM usage WHERE user_id = ? AND take_id = ?",
      )
      .get(id, takeId)!
    // Or one take could go on forever.
    return heardMs < MAX_TAKE_MS
  }

  /** Everyone without an invite has together cost what this server gives away in a month. */
  private freeIsUsedUp(): boolean {
    const { costUsd } = this.store.db
      .query<{ costUsd: number }, [number]>(
        "SELECT coalesce(sum(cost_usd), 0) AS costUsd FROM usage WHERE free AND created_at >= ?",
      )
      .get(thisMonth().from)!
    return costUsd >= this.freeMonthlyUsd
  }

  /** From `from` until just before `to`, for one user or for everyone who used something. Those who cost most first. */
  between(from: number, to: number, userId: string | null): PersonUsage[] {
    const rows = this.store.db
      .query<UsageLine & { user_id: string | null }, { from: number; to: number; userId: string | null }>(
        `SELECT user_id, kind, model, COUNT(DISTINCT take_id) AS takes, SUM(audio_ms) AS audioMs,
           SUM(input_tokens) AS inputTokens, SUM(output_tokens) AS outputTokens, SUM(cost_usd) AS costUsd
         FROM usage WHERE created_at >= $from AND created_at < $to AND ($userId IS NULL OR user_id = $userId)
         GROUP BY user_id, kind, model ORDER BY kind, costUsd DESC`,
      )
      .all({ from, to, userId })
    const people = Map.groupBy(rows, ({ user_id }) => user_id)
    const cost = ({ lines }: PersonUsage) => lines.reduce((sum, { costUsd }) => sum + costUsd, 0)
    return [...people]
      .map(([id, own]) => ({
        email: id && findUser(this.store, id)!.email,
        lines: own.map(({ user_id: _, ...line }) => line),
      }))
      .sort((a, b) => cost(b) - cost(a))
  }
}

function thisMonth(): { from: number; to: number } {
  const now = new Date()
  const start = (month: number) => Date.UTC(now.getUTCFullYear(), month)
  return { from: start(now.getUTCMonth()), to: start(now.getUTCMonth() + 1) }
}
