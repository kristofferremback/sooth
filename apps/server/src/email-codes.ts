import { HttpError } from "./http"
import { newSecret } from "./ids"
import type { WorkOs, WorkOsUser } from "./workos"

const DAY_MS = 24 * 60 * 60 * 1000
/** Anyone can have an email sent to any address, so there is a limit to what isn't used in a day. */
const MAX_A_DAY = { inbox: 10, visitor: 20, all: 500 }
/** Someone after another's account gets 50 guesses a day, each one in a million. */
const MAX_GUESSES = 5

interface SentCode {
  email: string
  /** Where mail to the address ends up, as far as one can tell. */
  inbox: string
  /** Null where nothing in front of the server says who asks. */
  visitor: string | null
  at: number
  guesses: number
  /** Null before it was sent and after it expired. */
  code: string | null
}

/** Proves that someone reads an email address: WorkOS makes a code and sends it there. */
export class EmailCodes {
  /** Those of the last day that weren't used, by an id that only the browser that asked has. */
  private readonly sent = new Map<string, SentCode>()

  constructor(
    private readonly workOs: WorkOs,
    private readonly codeMs: number,
  ) {}

  async send(email: string, visitor: string | null): Promise<string> {
    for (const [id, { at }] of this.sent) if (Date.now() - at > DAY_MS) this.sent.delete(id)
    const inbox = email.replace(/\+.*@/, "@")
    const others = [...this.sent.values()]
    if (
      others.length >= MAX_A_DAY.all ||
      others.filter((code) => code.inbox === inbox).length >= MAX_A_DAY.inbox ||
      (visitor && others.filter((code) => code.visitor === visitor).length >= MAX_A_DAY.visitor)
    ) {
      throw new HttpError(429, "too_many_codes", "Too many codes were asked for. Try again later.")
    }
    const id = newSecret()
    const sent: SentCode = { email, inbox, visitor, at: Date.now(), guesses: 0, code: null }
    this.sent.set(id, sent)
    try {
      sent.code = await this.workOs.emailCode(email)
    } catch (error) {
      this.sent.delete(id)
      throw error
    }
    setTimeout(() => void this.end(sent), this.codeMs).unref()
    return id
  }

  /** Whose address the code was sent to. */
  async use(id: string, code: string): Promise<WorkOsUser> {
    const sent = this.sent.get(id)
    if (!sent?.code || sent.guesses >= MAX_GUESSES) {
      throw new HttpError(400, "code_expired", "This code doesn't work any more. Get a new one.")
    }
    sent.guesses++
    if (code !== sent.code) throw new HttpError(400, "bad_code", "That isn't the code")
    const user = await this.workOs.signInWithEmailedCode(sent.email, code)
    this.sent.delete(id)
    sent.code = null
    return user
  }

  /** The codes that are left can't be used after this. */
  async close(): Promise<void> {
    await Promise.all([...this.sent.values()].map((sent) => this.end(sent)))
  }

  /** The address may be anyone's, so WorkOS doesn't keep it unless someone showed that it's theirs. */
  async forget(email: string): Promise<void> {
    // Another code for it only works while WorkOS has the account.
    const awaited = [...this.sent.values()].some((sent) => sent.code && sent.email === email)
    if (!awaited) await this.workOs.deleteAccount(email, "unverified")
  }

  private async end(sent: SentCode): Promise<void> {
    if (!sent.code) return
    sent.code = null
    await this.forget(sent.email)
  }
}
