import type { BunRequest, Server, ServerWebSocket } from "bun"
import { FRAME_HEADER_BYTES, MAX_FRAME_AUDIO_BYTES, type Change } from "@sooth/protocol"
import { createApiRoutes, type Handler, type Routes } from "./api"
import { Auth, redirect } from "./auth"
import { BackupCheck, restoreWithLitestream, type RestoreBackup } from "./backup-check"
import { createBlobs } from "./blobs"
import { OPENROUTER } from "./cleanup"
import type { Config } from "./config"
import { openDatabase, openLocalDatabase, type Store } from "./db"
import { EmailCodes } from "./email-codes"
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
import { findUser } from "./users"
import { WORKOS_URL, WorkOs } from "./workos"

/** A sealed recording of an hour, with room for what was said in any script. */
const MAX_BODY_BYTES = 24 * 1024 * 1024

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
  restoreBackup?: RestoreBackup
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
  const local = openLocalDatabase(config.dataDir)
  const keys = await Keys.open(local, blobs, timing.keyRetryMs, log)
  const store: Store = { db: openDatabase(config.dataDir, keys), local, keys }
  // Without a bucket there is no backup.
  const restoreBackup =
    deps.restoreBackup ?? (config.blobs.kind === "s3" ? restoreWithLitestream(config.dataDir) : null)
  const backupCheck = restoreBackup && new BackupCheck(store, restoreBackup, timing, log)
  const workOs =
    config.auth.kind === "workos"
      ? new WorkOs(config.auth.apiKey, config.auth.clientId, deps.workOsUrl ?? WORKOS_URL, log)
      : null
  const signIn = workOs && { workOs, emailCodes: new EmailCodes(workOs, timing.emailCodeMs) }
  const auth = new Auth(config, store, signIn, log)
  const changesAfter = (userId: string, number: number, limit: number): Change[] =>
    [...pieces.after(userId, number, limit), ...recordings.after(userId, number, limit)]
      .sort((a, b) => a.number - b.number)
      .slice(0, limit)
  const live = new LiveSockets(changesAfter, timing.liveAliveMs)
  const pieces = new Pieces(store, live.publish)
  const recordings = new Recordings(store, blobs, timing.saveRetryDelaysMs, live.publish, log)
  const usage = new Usage(store, config.freeMonthlyUsd, log)
  const cleanupService = { ...OPENROUTER, url: openRouterUrl, apiKey: config.openRouterKey, log }
  const takes = new TakeSockets({
    ownerOf: (userId, { takeId }) => {
      const user = findUser(store, userId)!
      return {
        id: user.id,
        publicKey: user.publicKey,
        refusal: usage.refusal(user, takeId),
        meter: usage.meter(userId, takeId),
        mayTidyUp: () => usage.mayTidyUp(user),
      }
    },
    save: (take) => recordings.save(take),
    discard: (userId, id) => recordings.remove(userId, id),
    findUpstream: createTranscription(config.providerKeys, providers, timing, log),
    cleanupService,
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
      store,
      auth,
      recordings,
      pieces,
      usage,
      cleanupService,
      latestVersion,
      keepOpen: (req, ms) => server.timeout(req, Math.ceil(ms / 1_000) + 5),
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
    // Apart from the server's own health: a broken backup must not take it down.
    "/healthz/backup": {
      GET: () => {
        if (!backupCheck) throw notFound("Backup")
        if (!backupCheck.works) throw new HttpError(503, "backup_broken", "The backup hasn't been restored for a day")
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
      await signIn?.emailCodes.close()
      await backupCheck?.stop()
      await keys.close()
      store.db.close()
      local.close()
    },
  }
}
