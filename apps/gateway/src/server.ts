import { readdirSync, renameSync, rmSync, statSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { BunRequest, Server } from "bun"
import { fromBase64 } from "@sooth/crypto"
import {
  correctionSchema,
  FRAME_HEADER_BYTES,
  MAX_FRAME_AUDIO_BYTES,
  OWN_MODEL,
  TAKE_ID,
  tidyUpSchema,
  type GatewayAbout,
} from "@sooth/protocol"
import { packRecording } from "@sooth/protocol/sealed-recording"
import { findLesson, tidyAgain, type CleanupService } from "@sooth/server/cleanup"
import { BRIEF_PROMPTS, FULL_PROMPTS } from "@sooth/server/cleanup-prompts"
import { errorResponse, HttpError, MAX_JSON_BYTES, notFound, readBody } from "@sooth/server/http"
import { consoleLog, describeError, type Log } from "@sooth/server/log"
import { sealTake, type FinishedTake } from "@sooth/server/recordings"
import { TakeSockets, type TakeSocketData } from "@sooth/server/take-socket"
import { DEFAULT_TIMING, type Timing } from "@sooth/server/timing"
import type { Certificate } from "./certificate"
import type { GatewayConfig, Home, Link } from "./config"
import { createSpeech } from "./speech"

/** A device brings a recording to the server within seconds. One that is never seen again doesn't. */
const KEEP_MS = 7 * 24 * 60 * 60_000
const SWEEP_EVERY_MS = 60 * 60_000

/** A small computer needs longer than a provider, and there is nothing else to try. */
const TIMING: Timing = { ...DEFAULT_TIMING, cleanupLiveMs: 20_000, cleanupFinalMs: 20_000, lessonMs: 14_000 }

/** As long as an app waits for it. */
const LEARN_WITHIN_S = 120

export interface GatewayDeps {
  certificate: Certificate | null
  log?: Log
  timing?: Partial<Timing>
}

export interface GatewayServer {
  port: number
  stop(): Promise<void>
}

export function textService({ text }: Pick<GatewayConfig, "text">, log: Log): CleanupService {
  const isBrief = text.prompts === "brief"
  return {
    url: `${text.url}/chat/completions`,
    apiKey: text.apiKey,
    model: text.model,
    extra: text.extra,
    prompts: isBrief ? BRIEF_PROMPTS : FULL_PROMPTS,
    seesOnlyWhatWasSaid: isBrief,
    canStop: true,
    readsAhead: true,
    meter: () => {},
    allowed: () => true,
    log,
  }
}

export function startGateway(config: GatewayConfig, home: Home, deps: GatewayDeps): GatewayServer {
  const { certificate, log = consoleLog } = deps
  const timing = { ...TIMING, ...deps.timing }
  const recordings = new Waiting(home.recordings)
  const service = textService(config, log)
  const learning = new Aside()
  const takes = new TakeSockets({
    ownerOf: (_, { sealTo }) => ({
      id: sealTo?.userId ?? "",
      publicKey: sealTo ? fromBase64(sealTo.publicKey) : null,
      refusal: null,
      meter: service.meter,
      mayTidyUp: service.allowed,
    }),
    save: (take) => recordings.save(take),
    discard: async (_, id) => recordings.remove(id),
    findUpstream: createSpeech(config.speech, log),
    cleanupService: service,
    timing,
    onTake: (over) => learning.stepAside(over),
    // A take knows only which of Sooth's models it would have had.
    log: (event, fields) =>
      log(event, event === "take_result" ? { ...fields, transcriptionModel: config.speech.model } : fields),
  })

  const about: GatewayAbout = { speech: config.speech.model, text: config.text.model }
  type Handler = (req: BunRequest, link: Link) => Response | Promise<Response>
  const linked = (handler: Handler) => async (req: BunRequest) => {
    try {
      const secret = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1]
      const link = secret && home.findLink(secret)
      if (!link) throw new HttpError(401, "not_linked", `${config.name} doesn’t know this link any more`)
      return await handler(req, link)
    } catch (error) {
      if (error instanceof HttpError) return errorResponse(error)
      log("request_failed", { method: req.method, ...describeError(error) })
      return errorResponse(new HttpError(500, "internal", "Something went wrong"))
    }
  }
  const recordingId = (req: BunRequest) => {
    const { id = "" } = req.params as Record<string, string>
    if (!TAKE_ID.test(id)) throw notFound("Recording")
    return id
  }

  const server: Server<TakeSocketData> = Bun.serve<TakeSocketData>({
    port: config.port,
    development: false,
    maxRequestBodySize: MAX_JSON_BYTES,
    tls: certificate ?? undefined,
    routes: {
      "/api/gateway": { GET: linked(() => Response.json(about)) },
      "/api/prompts": { GET: linked(() => Response.json(service.prompts)) },
      "/api/take": {
        GET: linked((req, link) => {
          const data: TakeSocketData = {
            kind: "take",
            userId: link.hash,
            take: null,
            client: null,
            heartbeat: undefined,
          }
          if (!server.upgrade(req, { data })) throw new HttpError(426, "upgrade_required", "Expected a WebSocket")
          return new Response()
        }),
      },
      "/api/tidy-up": {
        POST: linked(async (req) => {
          const asked = await readBody(req, tidyUpSchema)
          server.timeout(req, Math.ceil(timing.cleanupAgainMs / 1_000) + 5)
          return Response.json(await tidyAgain(service, asked, timing))
        }),
      },
      "/api/learn": {
        POST: linked(async (req) => {
          const correction = await readBody(req, correctionSchema)
          server.timeout(req, LEARN_WITHIN_S)
          const find = (cancel: AbortSignal) => findLesson(service, correction, timing.lessonMs, cancel)
          return Response.json(await learning.run(find, req.signal))
        }),
      },
      "/api/recordings/:id/sealed": {
        GET: linked(async (req) => {
          const file = Bun.file(recordings.path(recordingId(req)))
          if (!(await file.exists())) throw notFound("Recording")
          return new Response(file)
        }),
      },
      "/api/recordings/:id": {
        DELETE: linked((req) => {
          recordings.remove(recordingId(req))
          return new Response(null, { status: 204 })
        }),
      },
    },
    fetch: () => errorResponse(notFound("Page")),
    websocket: {
      maxPayloadLength: FRAME_HEADER_BYTES + MAX_FRAME_AUDIO_BYTES,
      ...takes.handler,
      // A link that is taken back ends in the middle of a sentence.
      message: (ws, data) =>
        home.links().some(({ hash }) => hash === ws.data.userId) ? takes.handler.message(ws, data) : ws.close(),
    },
  } as Bun.Serve.Options<TakeSocketData>)
  recordings.sweep()
  const sweeping = setInterval(() => recordings.sweep(), SWEEP_EVERY_MS)
  log("listening", { port: server.port, tls: certificate !== null })

  return {
    port: server.port!,
    stop: async () => {
      clearInterval(sweeping)
      await takes.shutdown()
      void server.stop(true)
    },
  }
}

/** Work that nobody waits for. A small computer does one thing at a time, so it stops while someone dictates. */
class Aside {
  private readonly takes = new Set<Promise<void>>()
  private stopping = new AbortController()

  stepAside(over: Promise<void>): void {
    this.takes.add(over)
    this.stopping.abort()
    void over.then(() => this.takes.delete(over))
  }

  /** Starts again from the beginning after each time it had to stop. */
  async run<T>(work: (cancel: AbortSignal) => Promise<T>, unwanted: AbortSignal): Promise<T> {
    for (;;) {
      while (this.takes.size) await Promise.all(this.takes)
      if (this.stopping.signal.aborted) this.stopping = new AbortController()
      const { signal } = this.stopping
      const result = await work(AbortSignal.any([signal, unwanted]))
      if (!signal.aborted || unwanted.aborted) return result
    }
  }
}

/** Recordings that a device still has to fetch. Only their owner can open them, not even this computer. */
class Waiting {
  constructor(private readonly dir: string) {}

  path(id: string): string {
    return join(this.dir, `${id}.sealed`)
  }

  async save(take: FinishedTake): Promise<void> {
    const { cleanupLevel } = take.models
    const models = { transcriptionModel: OWN_MODEL.id, cleanupModel: OWN_MODEL.id, cleanupLevel }
    const path = this.path(take.id)
    await writeFile(`${path}.new`, packRecording(await sealTake({ ...take, models })), { mode: 0o600 })
    renameSync(`${path}.new`, path)
  }

  remove(id: string): void {
    rmSync(this.path(id), { force: true })
  }

  sweep(): void {
    for (const name of readdirSync(this.dir)) {
      const path = join(this.dir, name)
      if (statSync(path).mtimeMs < Date.now() - KEEP_MS) rmSync(path)
    }
  }
}
