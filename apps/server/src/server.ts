import type { BunRequest, Server } from "bun"
import { createApiRoutes, type Handler, type Routes } from "./api"
import { Auth, GOOGLE_ENDPOINTS, type GoogleEndpoints } from "./auth"
import { createBlobs } from "./blobs"
import { OPENROUTER_URL } from "./cleanup"
import type { Config } from "./config"
import { openDatabase } from "./db"
import { errorResponse, HttpError, notFound, securityHeaders } from "./http"
import { consoleLog, describeError, type Log } from "./log"
import { Recordings } from "./recordings"
import { TakeSockets, type TakeSocketData } from "./take-socket"
import { DEFAULT_TIMING, type Timing } from "./timing"
import { createTranscription, type ProviderOverrides } from "./transcription"
import { Usage } from "./usage"

/** What an hour of talking became, sealed, in any script. */
const MAX_BODY_BYTES = 5 * 1024 * 1024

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
}

export interface SoothServer {
  port: number
  /** Stops accepting takes, lets finished ones save, then closes everything. */
  stop(): Promise<void>
}

export function createServer(config: Config, deps: ServerDeps = {}): SoothServer {
  const { web, log = consoleLog, providers = {}, openRouterUrl = OPENROUTER_URL, google = GOOGLE_ENDPOINTS } = deps
  const timing = { ...DEFAULT_TIMING, ...deps.timing }
  const { baseUrl } = config
  const db = openDatabase(config.dataDir)
  const auth = new Auth(config, db, google, log)
  const recordings = new Recordings(db, createBlobs(config.blobs), timing.saveRetryDelaysMs, log)
  const usage = new Usage(db, log)
  const takes = new TakeSockets({
    db,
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
    ...createApiRoutes({ baseUrl, db, auth, recordings, usage, timing, log }),
    "/healthz": {
      GET: () => {
        db.query("SELECT 1").get()
        return new Response("ok")
      },
    },
    "/login": { GET: (req) => auth.login(new URL(req.url).searchParams.get("next") ?? "/") },
    "/auth/callback": { GET: signIn },
    // An invite is for an email address, so signing in with that address is all it takes.
    "/invite/:token": { GET: () => auth.login("/") },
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
    const { user } = auth.requireDevice(req)
    if (takes.closing) throw new HttpError(503, "restarting", "The server is restarting. Try again.")
    const upgraded = server.upgrade(req, { data: { userId: user.id, take: null, client: null, heartbeat: undefined } })
    if (!upgraded) throw new HttpError(426, "upgrade_required", "Expected a WebSocket")
    return new Response()
  }

  const server: Server<TakeSocketData> = Bun.serve<TakeSocketData>({
    port: config.port,
    // Without sign-in, anyone who can reach it is the owner.
    hostname: config.auth.kind === "disabled" ? "127.0.0.1" : undefined,
    development: false,
    maxRequestBodySize: MAX_BODY_BYTES,
    routes: { ...guardedRoutes, "/api/take": { GET: guarded("/api/take", openTake) } },
    fetch: guarded("fallback", fallback),
    websocket: takes.handler,
  } as Bun.Serve.Options<TakeSocketData>)
  log("listening", { port: server.port, baseUrl })

  return {
    port: server.port!,
    stop: async () => {
      await takes.shutdown()
      // Closes at once. Its promise never resolves after a server-side ws.close() (Bun 1.3.14), so it isn't awaited.
      void server.stop(true)
      db.close()
    },
  }
}
