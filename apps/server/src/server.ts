import type { BunRequest, Server, ServerWebSocket } from "bun"
import { FRAME_HEADER_BYTES, MAX_FRAME_AUDIO_BYTES, type Change } from "@sooth/protocol"
import { createApiRoutes, type Handler, type Routes } from "./api"
import { Auth, GOOGLE_ENDPOINTS, redirect, type GoogleEndpoints } from "./auth"
import { createBlobs } from "./blobs"
import { OPENROUTER_URL } from "./cleanup"
import type { Config } from "./config"
import { openDatabase, openLocalDatabase, type Store } from "./db"
import { EmailCodes, WORKOS_URL } from "./email-codes"
import { errorResponse, HttpError, notFound, securityHeaders } from "./http"
import { Keys } from "./keys"
import { createLatestVersion, LATEST_RELEASE_URL } from "./latest-version"
import { consoleLog, describeError, type Log } from "./log"
import { Recordings } from "./recordings"
import { TakeSockets, type TakeSocketData } from "./take-socket"
import { LiveSockets, type LiveSocketData } from "./live-socket"
import { Pieces } from "./pieces"
import { DEFAULT_TIMING, type Timing } from "./timing"
import { createTranscription, type ProviderOverrides } from "./transcription"
import { Usage } from "./usage"

/** What an hour of talking became, sealed, in any script. */
const MAX_BODY_BYTES = 5 * 1024 * 1024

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
  google?: GoogleEndpoints
  workOsUrl?: string
  latestReleaseUrl?: string
}

export interface SoothServer {
  port: number
  /** Stops accepting takes, lets finished ones save, then closes everything. */
  stop(): Promise<void>
}

export async function createServer(config: Config, deps: ServerDeps = {}): Promise<SoothServer> {
  const { web, log = consoleLog, providers = {}, openRouterUrl = OPENROUTER_URL, google = GOOGLE_ENDPOINTS } = deps
  const latestVersion = createLatestVersion(deps.latestReleaseUrl ?? LATEST_RELEASE_URL, log)
  const timing = { ...DEFAULT_TIMING, ...deps.timing }
  const { baseUrl } = config
  const blobs = createBlobs(config.blobs)
  const local = openLocalDatabase(config.dataDir)
  const keys = await Keys.open(local, blobs, timing.keyRetryMs, log)
  const store: Store = { db: openDatabase(config.dataDir, keys), local, keys }
  const workOsKey = config.auth.kind === "google" && config.auth.workOsKey
  const emailCodes = workOsKey
    ? new EmailCodes(workOsKey, deps.workOsUrl ?? WORKOS_URL, timing.emailCodeMs, log)
    : null
  const auth = new Auth(config, store, google, emailCodes, log)
  const changesAfter = (userId: string, number: number, limit: number): Change[] =>
    [...pieces.after(userId, number, limit), ...recordings.after(userId, number, limit)]
      .sort((a, b) => a.number - b.number)
      .slice(0, limit)
  const live = new LiveSockets(changesAfter, timing.liveAliveMs)
  const pieces = new Pieces(store, live.publish)
  const recordings = new Recordings(store, blobs, timing.saveRetryDelaysMs, live.publish, log)
  const usage = new Usage(store, config.freeMonthlyUsd, log)
  const takes = new TakeSockets({
    store,
    recordings,
    usage,
    findUpstream: createTranscription(config.providerKeys, providers, timing, log),
    cleanupService: { url: openRouterUrl, apiKey: config.openRouterKey, log },
    timing,
    log,
  })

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

  const signIn: Handler = async (req) => {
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
      store,
      auth,
      recordings,
      pieces,
      usage,
      latestVersion,
      timing,
      log,
      signedOut: (userId, deviceId) => live.signedOut(userId, deviceId),
      deleted: (userId) => {
        takes.deleted(userId)
        live.deleted(userId)
        void recordings.sweep()
      },
    }),
    "/healthz": {
      GET: () => {
        store.db.query("SELECT 1").get()
        return new Response("ok")
      },
    },
    "/login": { GET: (req) => auth.login(new URL(req.url).searchParams.get("next") ?? "/") },
    "/auth/callback": { GET: signIn },
    // An invite is for an email address, so signing in with that address is all it takes.
    "/invite/:token": { GET: () => redirect("/") },
  }
  const guardedRoutes = Object.fromEntries(
    Object.entries(routes).map(([route, methods]) => [
      route,
      Object.fromEntries(Object.entries(methods).map(([method, handler]) => [method, guarded(route, handler)])),
    ]),
  )

  const fallback: Handler = (req) => {
    if (!web || req.method !== "GET" || new URL(req.url).pathname.startsWith("/api/")) throw notFound("Page")
    return web(req)
  }

  const openTake: Handler = (req) => {
    const { user } = auth.requireActor(req)
    if (takes.closing) throw new HttpError(503, "restarting", "The server is restarting. Try again.")
    return upgrade(req, { kind: "take", userId: user.id, take: null, client: null, heartbeat: undefined })
  }
  const openLive: Handler = (req) => {
    const { user, deviceId } = auth.requireActor(req)
    return upgrade(req, { kind: "live", userId: user.id, deviceId, caughtUp: false, heartbeat: undefined })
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
      await emailCodes?.close()
      await keys.close()
      store.db.close()
      local.close()
    },
  }
}
