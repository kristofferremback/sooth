import { createHmac } from "node:crypto"
import { takeTurns, type Sql } from "./db"
import { HttpError } from "./http"
import { hashSecret, newSecret } from "./ids"
import { describeError, type Log } from "./log"
import type { WorkOs, WorkOsUser } from "./workos"

const DAY_MS = 24 * 60 * 60 * 1000
/** Anyone can have an email sent to any address, so there is a limit to what isn't used in a day. */
const MAX_A_DAY = { inbox: 10, visitor: 20, all: 500 }
/** Someone after another's account gets 50 guesses a day, each one in a million. */
const MAX_GUESSES = 5

/**
 * Proves that someone reads an email address: WorkOS makes a code and sends it there. Those of the last day that weren't
 * used are kept by the hash of an id that only the browser that asked has.
 */
export class EmailCodes {
  private readonly ending: Timer

  constructor(
    private readonly sql: Sql,
    private readonly workOs: WorkOs,
    private readonly secret: string,
    private readonly codeMs: number,
    private readonly log: Log,
  ) {
    void this.end()
    this.ending = setInterval(() => void this.end(), codeMs)
  }

  async send(email: string, visitor: string | null): Promise<string> {
    const id = newSecret()
    const idHash = hashSecret(id)
    // Where mail to the address ends up, as far as one can tell.
    const inbox = this.hash(email.replace(/\+.*@/, "@"))
    // Null where nothing in front of the server says who asks.
    const from = visitor && this.hash(visitor)
    await this.sql.begin(async (tx) => {
      await takeTurns(tx, "emailCodes")
      await tx`DELETE FROM email_codes WHERE sent_at < ${Date.now() - DAY_MS}`
      const [sent] = await tx<{ inbox: number; visitor: number; all: number }[]>`
        SELECT count(*) AS all, count(*) FILTER (WHERE inbox = ${inbox}) AS inbox,
          count(*) FILTER (WHERE visitor = ${from}) AS visitor
        FROM email_codes`
      if (sent!.all >= MAX_A_DAY.all || sent!.inbox >= MAX_A_DAY.inbox || sent!.visitor >= MAX_A_DAY.visitor) {
        throw new HttpError(429, "too_many_codes", "Too many codes were asked for. Try again later.")
      }
      await tx`
        INSERT INTO email_codes (id_hash, inbox, visitor, sent_at) VALUES (${idHash}, ${inbox}, ${from}, ${Date.now()})`
    })
    try {
      const code = await this.workOs.emailCode(email)
      await this.sql`UPDATE email_codes SET email = ${email}, code = ${code} WHERE id_hash = ${idHash}`
    } catch (error) {
      await this.sql`DELETE FROM email_codes WHERE id_hash = ${idHash}`
      throw error
    }
    return id
  }

  /** Whose address the code was sent to. */
  async use(id: string, code: string): Promise<WorkOsUser> {
    const idHash = hashSecret(id)
    const [sent] = await this.sql<{ email: string; code: string }[]>`
      UPDATE email_codes SET guesses = guesses + 1
      WHERE id_hash = ${idHash} AND code IS NOT NULL AND guesses < ${MAX_GUESSES} AND sent_at > ${this.oldest()}
      RETURNING email, code`
    if (!sent) throw new HttpError(400, "code_expired", "This code doesn't work any more. Get a new one.")
    if (code !== sent.code) throw new HttpError(400, "bad_code", "That isn't the code")
    const user = await this.workOs.signInWithEmailedCode(sent.email, code)
    await this.sql`DELETE FROM email_codes WHERE id_hash = ${idHash}`
    return user
  }

  /** Another server ends those that are left. */
  close(): void {
    clearInterval(this.ending)
  }

  /** The address may be anyone's, so WorkOS doesn't keep it unless someone showed that it's theirs. */
  async forget(email: string): Promise<void> {
    // Another code for it only works while WorkOS has the account.
    const { count } = await this.sql`
      SELECT 1 FROM email_codes WHERE email = ${email} AND sent_at > ${this.oldest()}`
    if (!count) await this.workOs.deleteAccount(email, "unverified")
  }

  /** When the oldest one was sent that still works. */
  private oldest(): number {
    return Date.now() - this.codeMs
  }

  private async end(): Promise<void> {
    try {
      const ended = await this.sql<{ id_hash: string; email: string }[]>`
        SELECT id_hash, email FROM email_codes WHERE email IS NOT NULL AND sent_at <= ${this.oldest()}`
      for (const { id_hash, email } of ended) {
        // First, or nobody knows any more that it has to be.
        await this.forget(email)
        await this.sql`UPDATE email_codes SET email = NULL, code = NULL WHERE id_hash = ${id_hash}`
      }
      await this.sql`DELETE FROM email_codes WHERE sent_at < ${Date.now() - DAY_MS}`
    } catch (error) {
      this.log("email_codes_failed", describeError(error))
    }
  }

  private hash(text: string): string {
    return createHmac("sha256", this.secret).update(text).digest("base64url")
  }
}
