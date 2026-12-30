import { HttpError } from "./http"
import type { Log } from "./log"

export const WORKOS_URL = "https://api.workos.com"

const TIMEOUT_MS = 10_000

/** Someone's account at WorkOS. Ours has the same address. */
export interface WorkOsUser {
  id: string
  email: string
  /** Whether someone has shown that they read the address. */
  email_verified: boolean
}

/** Finds out who someone is: it sends them to Google, or emails them a code. The session is ours. */
export class WorkOs {
  constructor(
    private readonly apiKey: string,
    private readonly clientId: string,
    private readonly url: string,
    private readonly log: Log,
  ) {}

  /** Where someone signs in with Google. They come back to `redirectUri`. */
  googleUrl(redirectUri: string, state: string): string {
    const params = new URLSearchParams({
      provider: "GoogleOAuth",
      client_id: this.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      state,
      // Without it Google picks the last account again, so nobody could switch.
      "provider_query_params[prompt]": "select_account",
    })
    return `${this.url}/user_management/authorize?${params}`
  }

  /** Whoever came back from Google with this code. */
  signInWithGoogle(code: string): Promise<WorkOsUser> {
    return this.authenticate("GoogleOAuth", { grant_type: "authorization_code", code })
  }

  signInWithEmailedCode(email: string, code: string): Promise<WorkOsUser> {
    return this.authenticate("MagicAuth", { grant_type: "urn:workos:oauth:grant-type:magic-auth:code", code, email })
  }

  /** WorkOS makes an account for the address, if it has none, and sends the code there. */
  async emailCode(email: string): Promise<string> {
    const answer = await this.request<{ code: string }>("POST", "magic_auth", { email })
    if (answer.ok) return answer.body.code
    const { status, reason } = answer
    this.log("email_code_not_sent", { status, reason })
    if (status === 429) throw new HttpError(429, "too_many_codes", "Too many codes were asked for. Try again later.")
    if (reason === "email_domain_not_deliverable") {
      throw new HttpError(400, "bad_request", "No email gets to this address")
    }
    throw new HttpError(502, "email_failed", "Signing in with an email code doesn't work right now")
  }

  /** False when that didn't work. `unverified` keeps an account whose owner has shown that they read the address. */
  async deleteAccount(email: string, only?: "unverified"): Promise<boolean> {
    const found = await this.request<{ data: WorkOsUser[] }>("GET", `users?${new URLSearchParams({ email })}`)
    const users = found.ok ? found.body.data.filter((user) => !only || !user.email_verified) : []
    const answers = await Promise.all(users.map(({ id }) => this.request("DELETE", `users/${encodeURIComponent(id)}`)))
    const failed = [found, ...answers].find((answer) => !answer.ok && answer.status !== 404)
    if (failed) this.log("workos_account_not_deleted", { status: failed.status })
    return !failed
  }

  private async authenticate(method: "GoogleOAuth" | "MagicAuth", proof: object): Promise<WorkOsUser> {
    const credentials = { client_id: this.clientId, client_secret: this.apiKey }
    const answer = await this.request<{ user: WorkOsUser; authentication_method: string }>("POST", "authenticate", {
      ...credentials,
      ...proof,
    })
    if (answer.ok) {
      const { user, authentication_method: used } = answer.body
      // Anyone can begin with another method that is on at WorkOS, such as a password for an address that isn't theirs.
      if (used === method && user.email_verified) return { ...user, email: user.email.toLowerCase() }
      this.log("workos_sign_in_refused", { method: used, verified: user.email_verified })
    } else {
      this.log("workos_sign_in_failed", { status: answer.status, reason: answer.reason })
      if (answer.reason === "email_verification_required") throw new UnverifiedEmail(answer.email)
    }
    throw new HttpError(502, "sign_in_failed", "Signing in didn’t work this time. Try again.")
  }

  private async request<T>(method: string, path: string, body?: object): Promise<Answer<T>> {
    const headers = { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" }
    const signal = AbortSignal.timeout(TIMEOUT_MS)
    const init = { method, headers, body: body && JSON.stringify(body), signal }
    try {
      const res = await fetch(`${this.url}/user_management/${path}`, init)
      const text = await res.text()
      if (res.ok) return { ok: true, status: res.status, body: (text ? JSON.parse(text) : null) as T }
      const refusal = parseRefusal(text)
      return { ok: false, status: res.status, reason: refusal.code ?? refusal.error, email: refusal.email }
    } catch {
      return { ok: false, status: null }
    }
  }
}

type Answer<T> =
  | { ok: true; status: number; body: T }
  /** The status is null when there was no answer that made sense. */
  | { ok: false; status: number | null; reason?: string; email?: string }

function parseRefusal(text: string): { code?: string; error?: string; email?: string } {
  try {
    return JSON.parse(text) as object
  } catch {
    return {}
  }
}

/** WorkOS wants to see a code that it sent to the address first. */
export class UnverifiedEmail extends HttpError {
  constructor(readonly email: string | undefined) {
    super(403, "unverified_email", "We couldn’t be sure that this address is yours. Get a code by email instead.")
  }
}
