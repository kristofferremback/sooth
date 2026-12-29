import type { Database } from "bun:sqlite"
import { createHmac, timingSafeEqual } from "node:crypto"
import { USER_HEADER, USER_PARAM } from "@sooth/protocol"
import type { AuthConfig, Config } from "./config"
import { HttpError } from "./http"
import { hashSecret, newSecret } from "./ids"
import type { Log } from "./log"
import { ensureUser, findUser, type User } from "./users"

const SESSION_COOKIE = "sooth_session"
const STATE_COOKIE = "sooth_oauth"
const SESSION_MS = 30 * 24 * 60 * 60 * 1000
const LAST_USED_THROTTLE_MS = 60_000

export interface GoogleEndpoints {
  authorize: string
  token: string
}
export const GOOGLE_ENDPOINTS: GoogleEndpoints = {
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
}

export interface Actor {
  user: User
  /** Null for a browser session. */
  deviceId: string | null
}

export class Auth {
  /** Whose every browser is when sign-in is off. */
  private readonly devEmail: string | null

  constructor(
    private readonly config: Config,
    private readonly db: Database,
    private readonly google: GoogleEndpoints,
    private readonly log: Log,
  ) {
    this.devEmail = config.auth.kind === "disabled" ? (config.ownerEmails[0] ?? "dev@localhost") : null
  }

  isOwner(user: User): boolean {
    return user.email === this.devEmail || this.config.ownerEmails.includes(user.email)
  }

  /** A device by its bearer token, or else the signed-in browser. */
  requireActor(req: Request): Actor {
    if (req.headers.has("authorization")) return this.requireDevice(req)
    return { user: this.requireBrowser(req), deviceId: null }
  }

  requireDevice(req: Request): Actor {
    const token = req.headers.get("authorization")?.match(/^Bearer (sooth_.+)$/)?.[1]
    const device =
      token &&
      this.db
        .query<{ id: string; user_id: string; last_used_at: number | null }, [string]>(
          "SELECT id, user_id, last_used_at FROM devices WHERE token_hash = ? AND revoked_at IS NULL",
        )
        .get(hashSecret(token))
    const user = device && findUser(this.db, device.user_id)
    if (!device || !user) throw new HttpError(401, "unauthorized", "This device isn't signed in")
    if (Date.now() - (device.last_used_at ?? 0) > LAST_USED_THROTTLE_MS) {
      this.db.query("UPDATE devices SET last_used_at = ? WHERE id = ?").run(Date.now(), device.id)
    }
    return { user, deviceId: device.id }
  }

  requireBrowser(req: Request): User {
    const userId = this.devEmail ? ensureUser(this.db, this.devEmail, true) : this.readSession(req)
    const user = userId && findUser(this.db, userId)
    if (!user) throw new HttpError(401, "unauthorized", "Sign in first")
    // A socket is opened with a GET, and the browser lets every page do that.
    const reads = req.method === "GET" && !req.headers.has("upgrade")
    if (!reads && req.headers.get("origin") !== this.config.baseUrl) {
      throw new HttpError(403, "bad_origin", "Request came from another site")
    }
    // The cookie belongs to the whole browser, so it can change under a page that was opened by another account.
    const expected = req.headers.get(USER_HEADER) ?? new URL(req.url).searchParams.get(USER_PARAM)
    if (expected && expected !== user.id) {
      throw new HttpError(409, "account_changed", "Another account signed in in this browser")
    }
    return user
  }

  login(next: string): Response {
    const path = this.safeNextPath(next)
    if (this.config.auth.kind === "disabled") return redirect(path)
    const state = newSecret()
    const params = new URLSearchParams({
      client_id: this.config.auth.clientId,
      redirect_uri: this.redirectUri(),
      response_type: "code",
      scope: "openid email",
      state,
      // Without it Google picks the last account again, so nobody could switch.
      prompt: "select_account",
    })
    return redirect(`${this.google.authorize}?${params}`, [
      this.cookie(STATE_COOKIE, `${state}:${encodeURIComponent(path)}`, 600),
    ])
  }

  async callback(req: Request): Promise<Response> {
    const { auth } = this.config
    if (auth.kind === "disabled") return redirect("/")
    const params = new URL(req.url).searchParams
    const code = params.get("code")
    const [state] = (readCookie(req, STATE_COOKIE) ?? "").split(":")
    if (!code || !state || params.get("state") !== state) {
      throw new HttpError(400, "bad_callback", "Sign-in expired. Try again.")
    }
    const email = await this.googleEmail(code, auth)
    const userId = this.admit(email)
    if (!userId) {
      this.log("login_refused")
      throw new HttpError(403, "not_invited", `${email} isn’t invited to Sooth. Ask an owner to invite this address.`)
    }
    return redirect(this.nextPath(req), [
      this.cookie(SESSION_COOKIE, signSession(userId, auth.sessionSecret), SESSION_MS / 1000),
      this.cookie(STATE_COOKIE, "", 0),
    ])
  }

  /** Where the sign-in that `req` comes back from was headed. */
  nextPath(req: Request): string {
    const [, encodedPath] = (readCookie(req, STATE_COOKIE) ?? "").split(":")
    // The state cookie isn't signed, so its path is checked again.
    return this.safeNextPath(decodeURIComponent(encodedPath || "/"))
  }

  /** Also for a browser whose account was just deleted. */
  signedOut(): Response {
    return new Response(null, { status: 204, headers: { "set-cookie": this.cookie(SESSION_COOKIE, "", 0) } })
  }

  private async googleEmail(code: string, auth: AuthConfig & { kind: "google" }): Promise<string> {
    const res = await fetch(this.google.token, {
      method: "POST",
      body: new URLSearchParams({
        code,
        client_id: auth.clientId,
        client_secret: auth.clientSecret,
        redirect_uri: this.redirectUri(),
        grant_type: "authorization_code",
      }),
    })
    const { id_token: idToken } = res.ok ? ((await res.json()) as { id_token?: string }) : {}
    if (!idToken) {
      this.log("google_token_exchange_failed", { status: res.status })
      throw new HttpError(502, "google_failed", "Google sign-in failed. Try again.")
    }
    // It came straight from Google over TLS, so its signature needs no check.
    const claims = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString()) as {
      email?: string
      email_verified?: boolean
    }
    if (!claims.email || claims.email_verified !== true) {
      throw new HttpError(403, "unverified_email", "Google did not return a verified email")
    }
    return claims.email.toLowerCase()
  }

  /** The user id, or null when this server only lets invited people in and this isn't one. */
  private admit(email: string): string | null {
    return this.db.transaction(() => {
      const known = this.db.query("SELECT 1 FROM users WHERE email = ?").get(email)
      const invited = this.db
        .query("UPDATE invites SET accepted_at = ?1 WHERE email = ?2 AND accepted_at IS NULL AND expires_at > ?1")
        .run(Date.now(), email).changes
      const unlimited = invited > 0 || this.config.ownerEmails.includes(email)
      return known || unlimited || this.config.freeMonthlyUsd > 0 ? ensureUser(this.db, email, unlimited) : null
    })()
  }

  private readSession(req: Request): string | null {
    const { auth } = this.config
    const cookie = readCookie(req, SESSION_COOKIE)
    if (!cookie || auth.kind === "disabled") return null
    const [userId, expiresAt] = cookie.split(".")
    if (!userId || Number(expiresAt) < Date.now()) return null
    const expected = Buffer.from(sign(`${userId}.${expiresAt}`, auth.sessionSecret))
    const actual = Buffer.from(cookie)
    return actual.length === expected.length && timingSafeEqual(actual, expected) ? userId : null
  }

  private redirectUri(): string {
    return `${this.config.baseUrl}/auth/callback`
  }

  private cookie(name: string, value: string, maxAge: number): string {
    const secure = this.config.baseUrl.startsWith("https:") ? "; Secure" : ""
    return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`
  }

  /**
   * Resolving like a browser does exposes tricks such as `/\evil.com` as another origin. A path can still start with
   * two slashes after that, as `/.//evil.com` does, and a browser takes those for another origin.
   */
  private safeNextPath(next: string): string {
    const url = URL.parse(next, this.config.baseUrl)
    const safe = url?.origin === this.config.baseUrl && !url.pathname.startsWith("//")
    return safe ? url.pathname + url.search : "/"
  }
}

function sign(payload: string, secret: string): string {
  return `${payload}.${createHmac("sha256", secret).update(payload).digest("base64url")}`
}

export function signSession(userId: string, secret: string): string {
  return sign(`${userId}.${Date.now() + SESSION_MS}`, secret)
}

function readCookie(req: Request, name: string): string | null {
  for (const part of req.headers.get("cookie")?.split(";") ?? []) {
    const [key, ...value] = part.trim().split("=")
    if (key === name) return value.join("=")
  }
  return null
}

export function redirect(location: string, cookies: string[] = []): Response {
  return new Response(null, {
    status: 302,
    headers: [["location", location], ...cookies.map((cookie): [string, string] => ["set-cookie", cookie])],
  })
}
