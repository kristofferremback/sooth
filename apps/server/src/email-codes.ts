import { HttpError } from "./http"
import { newSecret } from "./ids"
import type { Log } from "./log"

export const WORKOS_URL = "https://api.workos.com"

const TIMEOUT_MS = 10_000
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
  live: { code: string; workOsUser: string } | null
}

const tooMany = () => new HttpError(429, "too_many_codes", "Too many codes were asked for. Try again later.")

/** Proves that someone reads an email address: WorkOS makes a code and sends it there. */
export class EmailCodes {
  /** Those of the last day that weren't used, by an id that only the browser that asked has. */
  private readonly sent = new Map<string, SentCode>()

  constructor(
    private readonly apiKey: string,
    private readonly url: string,
    private readonly codeMs: number,
    private readonly log: Log,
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
      throw tooMany()
    }
    const id = newSecret()
    const sent: SentCode = { email, inbox, visitor, at: Date.now(), guesses: 0, live: null }
    this.sent.set(id, sent)
    const res = await this.request("POST", "magic_auth", { email })
    if (!res?.ok) {
      this.sent.delete(id)
      const refusal = (await res?.json().catch(() => null)) as { code?: string; error?: string } | null | undefined
      const reason = refusal?.code ?? refusal?.error
      this.log("email_code_not_sent", { status: res?.status, reason })
      if (res?.status === 429) throw tooMany()
      if (reason === "email_domain_not_deliverable") {
        throw new HttpError(400, "bad_request", "No email gets to this address")
      }
      throw new HttpError(502, "email_failed", "Signing in with an email code doesn't work right now")
    }
    const { code, user_id: workOsUser } = (await res.json()) as { code: string; user_id: string }
    sent.live = { code, workOsUser }
    setTimeout(() => void this.end(sent), this.codeMs).unref()
    return id
  }

  /** The address that the code was sent to. */
  check(id: string, code: string): string {
    const sent = this.sent.get(id)
    if (!sent?.live || sent.guesses >= MAX_GUESSES) {
      throw new HttpError(400, "code_expired", "This code doesn't work any more. Get a new one.")
    }
    sent.guesses++
    if (code !== sent.live.code) throw new HttpError(400, "bad_code", "That isn't the code")
    this.sent.delete(id)
    void this.end(sent)
    return sent.email
  }

  /** The codes that are left can't be used after this. */
  async close(): Promise<void> {
    await Promise.all([...this.sent.values()].map((sent) => this.end(sent)))
  }

  /** WorkOS makes a user of every address. We have our own, so theirs would only be one more list of who uses Sooth. */
  private async end(sent: SentCode): Promise<void> {
    if (!sent.live) return
    const path = `users/${encodeURIComponent(sent.live.workOsUser)}`
    sent.live = null
    const res = await this.request("DELETE", path)
    // Two codes for one address share a user.
    if (!res?.ok && res?.status !== 404) this.log("workos_user_not_deleted", { status: res?.status })
  }

  /** Null when there was no answer. */
  private request(method: string, path: string, body?: object): Promise<Response | null> {
    const headers = { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" }
    const signal = AbortSignal.timeout(TIMEOUT_MS)
    const init = { method, headers, body: body && JSON.stringify(body), signal }
    return fetch(`${this.url}/user_management/${path}`, init).catch(() => null)
  }
}
