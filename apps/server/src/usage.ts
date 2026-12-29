import type { Database } from "bun:sqlite"
import type { PersonUsage, UsageLine } from "@sooth/protocol"
import { describeError, type Log } from "./log"

/** One request to a provider, or one connection to it. */
export type Use =
  | { kind: "speech"; model: UsageLine["model"]; audioMs: number; costUsd: number }
  | { kind: "tidyUp"; model: UsageLine["model"]; inputTokens: number; outputTokens: number; costUsd: number }
export type Meter = (use: Use) => void

/** What everyone costs. It has no content, and stays when a recording is deleted or was never saved. */
export class Usage {
  constructor(
    private readonly db: Database,
    private readonly log: Log,
  ) {}

  meter(userId: string, takeId: string): Meter {
    return (use) => {
      const { audioMs, inputTokens, outputTokens } = { audioMs: 0, inputTokens: 0, outputTokens: 0, ...use }
      try {
        this.db
          .query(
            `INSERT INTO usage (user_id, take_id, created_at, kind, model, audio_ms, input_tokens, output_tokens, cost_usd)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            userId,
            takeId,
            Date.now(),
            use.kind,
            use.model,
            Math.round(audioMs),
            inputTokens,
            outputTokens,
            use.costUsd,
          )
      } catch (error) {
        // Nobody should lose what they said because it couldn't be counted.
        this.log("usage_failed", { takeId, ...describeError(error) })
      }
    }
  }

  /** From `from` until just before `to`, for one user or for everyone who used something. Those who cost most first. */
  between(from: number, to: number, userId: string | null): PersonUsage[] {
    const rows = this.db
      .query<UsageLine & { email: string }, { from: number; to: number; userId: string | null }>(
        `SELECT email, kind, model, COUNT(DISTINCT take_id) AS takes, SUM(audio_ms) AS audioMs,
           SUM(input_tokens) AS inputTokens, SUM(output_tokens) AS outputTokens, SUM(cost_usd) AS costUsd
         FROM usage JOIN users ON users.id = user_id
         WHERE usage.created_at >= $from AND usage.created_at < $to AND ($userId IS NULL OR user_id = $userId)
         GROUP BY user_id, kind, model ORDER BY kind, costUsd DESC`,
      )
      .all({ from, to, userId })
    const people = Map.groupBy(rows, ({ email }) => email)
    const cost = ({ lines }: PersonUsage) => lines.reduce((sum, { costUsd }) => sum + costUsd, 0)
    return [...people]
      .map(([email, own]) => ({ email, lines: own.map(({ email: _, ...line }) => line) }))
      .sort((a, b) => cost(b) - cost(a))
  }
}
