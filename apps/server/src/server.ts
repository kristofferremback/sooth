import type { BunRequest, Server, ServerWebSocket } from "bun"
import { FRAME_HEADER_BYTES, MAX_FRAME_AUDIO_BYTES } from "@sooth/protocol"
import { createApiRoutes, type Handler, type Routes } from "./api"
import { Auth, redirect } from "./auth"
import { createBlobs } from "./blobs"
import { changesAfter } from "./changes"
import { OPENROUTER } from "./cleanup"
import type { Config } from "./config"
import { connect, migrate } from "./db"
import { EmailCodes } from "./email-codes"
import { errorResponse, HttpError, notFound, securityHeaders } from "./http"
import { createLatestVersion, LATEST_RELEASE_URL } from "./latest-version"
import { consoleLog, describeError, type Log } from "./log"
import { listen, notify } from "./notices"
import { Recordings } from "./recordings"
import { newTakeSocket, TakeSockets, type TakeSocketData } from "./take-socket"
import { LiveSockets, newLiveSocket, type LiveSocketData } from "./live-socket"
import { DEFAULT_TIMING, type Timing } from "./timing"
import { createTranscription, keepProvidersEmpty, type ProviderOverrides } from "./transcription"
import { Usage } from "./usage"
import { findUser } from "./users"
import { WORKOS_URL, WorkOs } from "./workos"

/** A sealed recording of an hour, with room for what was said in any script. */
const MAX_BODY_BYTES = 24 * 1024 * 1024

/** What the database gets to finish what was asked of it. */
const STOP_SECONDS = 3

type SocketData = TakeSocketData | LiveSocketData

/** Why signing in with Google failed, and the path it was for. */
export interface SignInFailure {
  error: HttpError
  next: string
}
export type Web = (req: Request, failure?: SignInFailure) => Response | Promise<Response>

export interface ServerDeps {
  /** Serves the HTML routes: every GET that isn't part of the API. */
  web?: Web
  log?: Log
  timing?: Partial<Timing>
  providers?: ProviderOverrides
  openRouterUrl?: string
  workOsUrl?: string
  latestReleaseUrl?: string
}

export interface SoothServer {
  port: number
  /** Stops accepting takes, lets finished ones save, then closes everything. */
  stop(): Promise<void>
}

export async function createServer(config: Config, deps: ServerDeps = {}): Promise<SoothServer> {
  const { web, log = consoleLog, providers = {}, openRouterUrl = OPENROUTER.url } = deps
  const latestVersion = createLatestVersion(deps.latestReleaseUrl ?? LATEST_RELEASE_URL, log)
  const timing = { ...DEFAULT_TIMING, ...deps.timing }
  const { baseUrl } = config
  const blobs = createBlobs(config.blobs)
  const sql = connect(config.databaseUrl)
  await migrate(sql)
  const { auth: signInConfig } = config
  const createSignIn = () => {
    if (signInConfig.kind === "disabled") return null
    const { apiKey, clientId, sessionSecret } = signInConfig
    const workOs = new WorkOs(apiKey, clientId, deps.workOsUrl ?? WORKOS_URL, log)
    return { workOs, emailCodes: new EmailCodes(sql, workOs, sessionSecret, timing.emailCodeMs, log) }
  }
  const signIn = createSignIn()
  const auth = new Auth(config, sql, signIn, log)
  const live = new LiveSockets(
    (...asked) => changesAfter(sql, ...asked),
    (...who) => auth.isSignedIn(...who),
    timing.liveAliveMs,
    log,
  )
  const recordings = new Recordings(sql, blobs, timing.saveRetryDelaysMs, log)
  const usage = new Usage(sql, config.freeMonthlyUsd, log)
  const cleanupService = { ...OPENROUTER, url: openRouterUrl, apiKey: config.openRouterKey, log }
  const takes = new TakeSockets({
    ownerOf: async (userId, { takeId }) => {
      const user = await findUser(sql, userId)
      if (!user) throw new HttpError(401, "unauthorized", "Sign in first")
      return {
        id: user.id,
        publicKey: user.publicKey,
        refusal: await usage.refusal(user, takeId),
        meter: usage.meter(userId, takeId),
        mayTidyUp: () => usage.mayTidyUp(user),
      }
    },
    save: (take) => recordings.save(take),
    discard: (userId, id) => recordings.remove(userId, id),
    onCancel: (userId, takeId) => notify(sql, { kind: "cancelled", userId, takeId }),
    findUpstream: createTranscription(config.providerKeys, providers, timing, log),
    cleanupService,
    timing,
    log,
  })
  const emptying = keepProvidersEmpty(config.providerKeys, providers, timing, log)
  await listen(
    sql,
    (notice) => {
      const { kind, userId } = notice
      if (kind === "changed") live.changed(userId)
      else if (kind === "signedOut") live.signedOut(userId, notice.deviceId)
      else if (kind === "cancelled") takes.cancelled(userId, notice.takeId)
      else {
        takes.deleted(userId)
        live.deleted(userId)
      }
    },
    () => live.reconnect(),
  )

  const headers = Object.entries(securityHeaders(baseUrl.startsWith("https:")))
  const guarded = (route: string, handler: Handler) => async (req: BunRequest) => {
    const response = await respond(route, handler, req)
    for (const [name, value] of headers) response.headers.set(name, value)
    if (route.startsWith("/api/")) response.headers.set("cache-control", "no-store")
    return response
  }
  const respond = async (route: string, handler: Handler, req: BunRequest) => {
    try {
      return await handler(req)
    } catch (error) {
      if (error instanceof HttpError) return errorResponse(error)
      log("request_failed", { method: req.method, route, ...describeError(error) })
      return errorResponse(new HttpError(500, "internal", "Something went wrong"))
    }
  }

  const callback: Handler = async (req) => {
    try {
      return await auth.callback(req)
    } catch (error) {
      if (error instanceof HttpError && web) return web(req, { error, next: auth.nextPath(req) })
      throw error
    }
  }

  const routes: Routes = {
    ...createApiRoutes({
      baseUrl,
      sql,
      auth,
      recordings,
      usage,
      cleanupService,
      latestVersion,
      keepOpen: (req, ms) => server.timeout(req, Math.ceil(ms / 1_000) + 5),
      timing,
      log,
    }),
    "/healthz": {
      GET: async () => {
        await sql`SELECT 1`
        return new Response("ok")
      },
    },
    "/login": { GET: (req) => auth.login(new URL(req.url).searchParams.get("next") ?? "/app") },
    "/auth/callback": { GET: callback },
    // An invite is for an email address, so signing in with that address is all it takes.
    "/invite/:token": { GET: () => redirect("/app") },
  }
  const guardedRoutes = Object.fromEntries(
    Object.entries(routes).map(([route, methods]) => [
      route,
      Object.fromEntries(Object.entries(methods).map(([method, handler]) => [method, guarded(route, handler)])),
    ]),
  )

  const fallback: Handler = (req) => {
    if (!web || !["GET", "HEAD"].includes(req.method) || new URL(req.url).pathname.startsWith("/api/"))
      throw notFound("Page")
    return web(req)
  }

  const openTake: Handler = async (req) => {
    const { user } = await auth.requireActor(req)
    if (takes.closing) throw new HttpError(503, "restarting", "The server is restarting. Try again.")
    return upgrade(req, newTakeSocket(user.id))
  }
  const openLive: Handler = async (req) => {
    const { user, deviceId } = await auth.requireActor(req)
    return upgrade(req, newLiveSocket(user.id, deviceId))
  }
  const upgrade = (req: BunRequest, data: SocketData) => {
    if (!server.upgrade(req, { data })) throw new HttpError(426, "upgrade_required", "Expected a WebSocket")
    return new Response()
  }
  const isTake = (ws: ServerWebSocket<SocketData>): ws is ServerWebSocket<TakeSocketData> => ws.data.kind === "take"
  const isLive = (ws: ServerWebSocket<SocketData>): ws is ServerWebSocket<LiveSocketData> => ws.data.kind === "live"

  const server: Server<SocketData> = Bun.serve<SocketData>({
    port: config.port,
    // Without sign-in, anyone who can reach it is the owner.
    hostname: config.auth.kind === "disabled" ? "127.0.0.1" : undefined,
    development: false,
    maxRequestBodySize: MAX_BODY_BYTES,
    routes: {
      ...guardedRoutes,
      "/api/take": { GET: guarded("/api/take", openTake) },
      "/api/live": { GET: guarded("/api/live", openLive) },
    },
    fetch: guarded("fallback", fallback),
    websocket: {
      maxPayloadLength: FRAME_HEADER_BYTES + MAX_FRAME_AUDIO_BYTES,
      open: (ws) => (isTake(ws) ? takes.handler.open(ws) : isLive(ws) && live.handler.open(ws)),
      message: (ws, data) => (isTake(ws) ? takes.handler.message(ws, data) : isLive(ws) && live.handler.message(ws, data)),
      close: (ws) => (isTake(ws) ? takes.handler.close(ws) : isLive(ws) && live.handler.close(ws)),
    },
  } as Bun.Serve.Options<SocketData>)
  void recordings.sweep()
  log("listening", { port: server.port, baseUrl })

  return {
    port: server.port!,
    stop: async () => {
      await takes.shutdown()
      // Closes at once. Its promise never resolves after a server-side ws.close() (Bun 1.3.14), so it isn't awaited.
      void server.stop(true)
      signIn?.emailCodes.close()
      clearInterval(emptying)
      await sql.end({ timeout: STOP_SECONDS })
    },
  }
}
