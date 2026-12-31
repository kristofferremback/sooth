import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BYTES_PER_MS, type Gateway } from "@sooth/protocol"
import type { LogFields } from "@sooth/server/log"
import type { Timing } from "@sooth/server/timing"
import { completion, said, speak } from "../../server/test/test-server"
import { certificateBase64, createCertificate, readCertificate } from "../src/certificate"
import { Home, type GatewayConfig } from "../src/config"
import { startGateway, type GatewayServer } from "../src/server"

const LOUD = 1_000
const WAV_HEADER = 44
const CHUNK_SAMPLES = (100 * BYTES_PER_MS) / 2

/** Like `speak`, but loud enough to count as someone talking, after a moment of silence. */
export const talk = (...words: number[]) => speak(0, ...words.map((word) => word && word + LOUD))

/** A speech model that writes the words that are in the audio, and a text model that writes them in capitals. */
export class FakeModels {
  readonly heard: { text: string; prompt: string | null; ms: number }[] = []
  readonly asked: { model: string; max_tokens: number; messages: { content: string }[]; [extra: string]: unknown }[] =
    []
  /** How many times someone hung up before it was done hearing. */
  hungUp = 0
  /** How many of the next recordings it can't hear. */
  failures = 0
  hearMs = 0
  silence = ""
  /** What it hears in anything, instead of the words that are in there. */
  hears: string | null = null
  tidyUp: (transcript: string) => Response | Promise<Response> = (transcript) => completion(transcript.toUpperCase())
  /** Of the text models that think out loud unless this is asked of them. */
  refuses: (request: object) => boolean = () => false
  private readonly server = Bun.serve({
    port: 0,
    routes: {
      "/v1/models": Response.json({ data: [{ id: "tiny" }] }),
      "/v1/audio/transcriptions": { POST: (req) => this.hear(req) },
      "/v1/chat/completions": { POST: (req) => this.answer(req) },
    },
  })
  readonly url = `http://localhost:${this.server.port}/v1`

  private async hear(req: Request): Promise<Response> {
    const form = await req.formData()
    const samples = new Int16Array((await (form.get("file") as File).arrayBuffer()).slice(WAV_HEADER))
    await Bun.sleep(this.hearMs)
    if (req.signal.aborted) {
      this.hungUp++
      return new Response()
    }
    if (this.failures-- > 0) return new Response("no", { status: 503 })
    const words: number[] = []
    // A piece can begin anywhere in a word.
    for (let at = CHUNK_SAMPLES / 2; at < samples.length; at += CHUNK_SAMPLES) {
      if (samples[at]) words.push(samples[at]! - LOUD)
    }
    const text = this.hears ?? (said(...words) || this.silence)
    this.heard.push({ text, prompt: form.get("prompt") as string | null, ms: samples.length / 16 })
    return Response.json({ text: ` ${text}\n` })
  }

  private async answer(req: Request): Promise<Response> {
    const request = (await req.json()) as (typeof this.asked)[number]
    this.asked.push(request)
    if (this.refuses(request)) return Response.json({ error: "no" }, { status: 400 })
    const said = request.messages.at(-1)!.content
    return this.tidyUp(said.match(/<transcript>\n([\s\S]*)\n<\/transcript>/)?.[1] ?? "yes")
  }

  stop(): void {
    void this.server.stop(true)
  }
}

/** On a port of its own, which it keeps. */
export class TestGateway {
  readonly home = new Home(mkdtempSync(join(tmpdir(), "sooth-gateway-")))
  readonly models = new FakeModels()
  readonly logs: { event: string; fields?: LogFields }[] = []
  readonly config: GatewayConfig
  private server: GatewayServer | null

  constructor(
    { tls = true }: { tls?: boolean } = {},
    private readonly timing: Partial<Timing> = { reopenDelaysMs: [5, 5, 5], speculateMs: 20, aliveMs: 200 },
  ) {
    const model = { url: this.models.url, model: "tiny", apiKey: "" }
    const text = { ...model, extra: {}, prompts: "full" as const }
    if (tls) createCertificate(this.home, "localhost")
    const url = `${tls ? "https" : "http"}://localhost`
    this.config = { name: "Desk", url, port: 0, tls, speech: model, text, server: "https://sooth.example.com" }
    this.server = this.serve()
    this.config.port = this.server.port
    this.config.url = `${url}:${this.server.port}`
  }

  private serve(): GatewayServer {
    const certificate = readCertificate(this.home)
    const log = (event: string, fields?: LogFields) => void this.logs.push({ event, fields })
    return startGateway(this.config, this.home, { certificate, log, timing: this.timing })
  }

  link(name = "me"): Gateway {
    const { url } = this.config
    const certificate = readCertificate(this.home)
    const secret = this.home.addLink(name)
    return { name: "Desk", url, secret, certificate: certificate && certificateBase64(certificate) }
  }

  async stop(): Promise<void> {
    await this.server?.stop()
    this.server = null
  }

  start(): void {
    this.server ??= this.serve()
  }

  async close(): Promise<void> {
    await this.stop()
    this.models.stop()
    rmSync(this.home.dir, { recursive: true, force: true })
  }
}
