import { createHmac, timingSafeEqual } from "node:crypto"
import { USER_HEADER, USER_PARAM } from "@sooth/protocol"
import { z } from "zod"
import type { AuthConfig, Config } from "./config"
import { takeTurns, type Sql } from "./db"
import type { EmailCodes } from "./email-codes"
import { HttpError, notFound, readBody } from "./http"
import { hashSecret, newSecret } from "./ids"
import { dropInvites } from "./invites"
import type { Log } from "./log"
import { notify } from "./notices"
import { isTestLab } from "./test-lab"
import { ensureUser, findUser, findUserId, type User } from "./users"
import { joinWaitlist, leaveWaitlist } from "./waitlist"
import { UnverifiedEmail, type WorkOs } from "./workos"

const SESSION_COOKIE = "sooth_session"
const STATE_COOKIE = "sooth_oauth"
const CODE_COOKIE = "sooth_code"
const SESSION_MS = 30 * 24 * 60 * 60 * 1000
const LAST_USED_THROTTLE_MS = 60_000

const addressBody = z.object({ email: z.email().toLowerCase() })
const codeBody = z.object({ code: z.string().regex(/^\d{6}$/) })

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
    private readonly sql: Sql,
    /** Null when sign-in is off. */
    private readonly signIn: { workOs: WorkOs; emailCodes: EmailCodes } | null,
    private readonly log: Log,
  ) {
    this.devEmail = config.auth.kind === "disabled" ? (config.ownerEmails[0] ?? "dev@localhost") : null
  }

  isOwner(user: User): boolean {
    return user.email === this.devEmail || this.config.ownerEmails.includes(user.email)
  }

  /** A device by its bearer token, or else the signed-in browser. */
  async requireActor(req: Request): Promise<Actor> {
    if (req.headers.has("authorization")) return this.requireDevice(req)
    return { user: await this.requireBrowser(req), deviceId: null }
  }

  /** A browser that signs out can't be told apart from the account's others, so only its account counts. */
  async isSignedIn(userId: string, deviceId: string | null): Promise<boolean> {
    const { count } = deviceId
      ? await this.sql`SELECT 1 FROM devices WHERE id = ${deviceId}`
      : await this.sql`SELECT 1 FROM users WHERE id = ${userId}`
    return count > 0
  }

  private async requireDevice(req: Request): Promise<Actor> {
    const token = req.headers.get("authorization")?.match(/^Bearer (sooth_.+)$/)?.[1]
    const [device] = await this.sql<{ id: string; user_id: string; last_used_at: number | null }[]>`
      SELECT id, user_id, last_used_at FROM devices WHERE token_hash = ${hashSecret(token ?? "")}`
    const user = device && (await findUser(this.sql, device.user_id))
    if (!device || !user) throw new HttpError(401, "unauthorized", "This device isn't signed in")
    if (Date.now() - (device.last_used_at ?? 0) > LAST_USED_THROTTLE_MS) {
      await this.sql`UPDATE devices SET last_used_at = ${Date.now()} WHERE id = ${device.id}`
    }
    return { user, deviceId: device.id }
  }

  async requireBrowser(req: Request): Promise<User> {
    const userId = this.devEmail ? await this.devUser(this.devEmail) : this.readSession(req)
    const user = userId && (await findUser(this.sql, userId))
    if (!user) throw new HttpError(401, "unauthorized", "Sign in first")
    // A socket is opened with a GET, and the browser lets every page do that.
    const reads = req.method === "GET" && !req.headers.has("upgrade")
    if (!reads) this.requireOwnPage(req)
    // The cookie belongs to the whole browser, so it can change under a page that was opened by another account.
    const expected = req.headers.get(USER_HEADER) ?? new URL(req.url).searchParams.get(USER_PARAM)
    if (expected && expected !== user.id) {
      throw new HttpError(409, "account_changed", "Another account signed in in this browser")
    }
    return user
  }

  private async devUser(email: string): Promise<string> {
    return (await findUserId(this.sql, email)) ?? this.sql.begin((tx) => ensureUser(tx, email, true))
  }

  private requireOwnPage(req: Request): void {
    if (req.headers.get("origin") !== this.config.baseUrl) {
      throw new HttpError(403, "bad_origin", "Request came from another site")
    }
  }

  login(next: string): Response {
    const path = this.safeNextPath(next)
    if (!this.signIn) return redirect(path)
    const state = newSecret()
    return redirect(this.signIn.workOs.googleUrl(`${this.config.baseUrl}/auth/callback`, state), [
      this.cookie(STATE_COOKIE, `${state}:${encodeURIComponent(path)}`, 600),
    ])
  }

  async callback(req: Request): Promise<Response> {
    const { auth } = this.config
    if (!this.signIn || auth.kind === "disabled") return redirect("/app")
    const params = new URL(req.url).searchParams
    const code = params.get("code")
    const [state] = (readCookie(req, STATE_COOKIE) ?? "").split(":")
    if (!code || !state || params.get("state") !== state) {
      throw new HttpError(400, "bad_callback", "Sign-in expired. Try again.")
    }
    const { workOs, emailCodes } = this.signIn
    const user = await workOs.signInWithGoogle(code).catch(async (error: unknown) => {
      if (error instanceof UnverifiedEmail && error.email) await emailCodes.forget(error.email.toLowerCase())
      throw error
    })
    const session = await this.startSession(user.email, auth, isTestLab(visitorAddress(req)))
    return redirect(this.nextPath(req), [session, this.cookie(STATE_COOKIE, "", 0)])
  }

  async sendCode(req: Request): Promise<Response> {
    this.requireOwnPage(req)
    const { email } = await readBody(req, addressBody)
    if (!this.signIn) throw notFound("Signing in by email")
    const id = await this.signIn.emailCodes.send(email, visitorAddress(req))
    return noContent([this.cookie(CODE_COOKIE, id, 600)])
  }

  async enterCode(req: Request): Promise<Response> {
    this.requireOwnPage(req)
    const { auth } = this.config
    const { code } = await readBody(req, codeBody)
    if (!this.signIn || auth.kind === "disabled") throw notFound("Signing in by email")
    const user = await this.signIn.emailCodes.use(readCookie(req, CODE_COOKIE) ?? "", code)
    return noContent([await this.startSession(user.email, auth), this.cookie(CODE_COOKIE, "", 0)])
  }

  /** The cookie for whoever has shown that this address is theirs. */
  private async startSession(email: string, auth: AuthConfig & { kind: "workos" }, testLab = false): Promise<string> {
    const userId = await this.admit(email, testLab)
    if (!userId) {
      this.log("waitlisted")
      // Without an account here they could never delete the one there.
      await this.signIn?.workOs.deleteAccount(email)
      throw new HttpError(403, "on_waitlist", `We’ll write to ${email} when you can start using Sooth.`)
    }
    return this.cookie(SESSION_COOKIE, signSession(userId, auth.sessionSecret), SESSION_MS / 1000)
  }

  /** Comes before ours is deleted, so that it can be tried again. */
  async deleteAtWorkOs({ email }: User): Promise<void> {
    if (!this.signIn || (await this.signIn.workOs.deleteAccount(email))) return
    throw new HttpError(502, "not_deleted", "Your account isn’t deleted. Try again in a moment.")
  }

  /** Where the sign-in that `req` comes back from was headed. */
  nextPath(req: Request): string {
    const [, encodedPath] = (readCookie(req, STATE_COOKIE) ?? "").split(":")
    // The state cookie isn't signed, so its path is checked again.
    return this.safeNextPath(decodeURIComponent(encodedPath || "/app"))
  }

  async logout({ id }: User): Promise<Response> {
    await notify(this.sql, { kind: "signedOut", userId: id, deviceId: null })
    return this.signedOut()
  }

  /** Also for a browser whose account was just deleted. */
  signedOut(): Response {
    return noContent([this.cookie(SESSION_COOKIE, "", 0)])
  }

  /**
   * The user id, or null when this server only lets invited people in and this isn't one: they're on the waitlist then.
   * Google's test devices get in, with nothing to spend.
   */
  private admit(email: string, testLab: boolean): Promise<string | null> {
    return this.sql.begin(async (tx) => {
      await takeTurns(tx, "addresses")
      const known = await findUserId(tx, email)
      const unlimited = (await dropInvites(tx, email)) || this.config.ownerEmails.includes(email)
      if (!known && !unlimited && !testLab && this.config.freeMonthlyUsd === 0) {
        await joinWaitlist(tx, email)
        return null
      }
      await leaveWaitlist(tx, { email })
      return ensureUser(tx, email, unlimited)
    })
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
    return safe ? url.pathname + url.search : "/app"
  }
}

function sign(payload: string, secret: string): string {
  return `${payload}.${createHmac("sha256", secret).update(payload).digest("base64url")}`
}

function signSession(userId: string, secret: string): string {
  return sign(`${userId}.${Date.now() + SESSION_MS}`, secret)
}

function readCookie(req: Request, name: string): string | null {
  for (const part of req.headers.get("cookie")?.split(";") ?? []) {
    const [key, ...value] = part.trim().split("=")
    if (key === name) return value.join("=")
  }
  return null
}

/** The host in front of the server sets it, whatever the visitor sent. */
const visitorAddress = (req: Request) => req.headers.get("x-real-ip")

const setCookies = (cookies: string[]) => cookies.map((cookie): [string, string] => ["set-cookie", cookie])
const noContent = (cookies: string[]) => new Response(null, { status: 204, headers: setCookies(cookies) })

export function redirect(location: string, cookies: string[] = []): Response {
  return new Response(null, { status: 302, headers: [["location", location], ...setCookies(cookies)] })
}
