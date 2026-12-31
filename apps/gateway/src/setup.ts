import { hostname } from "node:os"
import { createInterface } from "node:readline/promises"
import { certifies, createCertificate, readCertificate } from "./certificate"
import type { GatewayConfig, Home } from "./config"
import { checkSpeech, listModels, tuneText } from "./probe"
import type { Speech } from "./speech"

const DEFAULT_PORT = 7_717
const DEFAULT_SPEECH_URL = "http://localhost:8080/v1"
/** Ollama's. */
const DEFAULT_TEXT_URL = "http://localhost:11434/v1"
const DEFAULT_SERVER = "https://sooth.seer.build"

export const SETUP_OPTIONS = {
  name: { type: "string" },
  address: { type: "string" },
  port: { type: "string" },
  "no-tls": { type: "boolean" },
  "speech-url": { type: "string" },
  "speech-model": { type: "string" },
  "text-url": { type: "string" },
  "text-model": { type: "string" },
  prompts: { type: "string" },
  server: { type: "string" },
} as const
export type SetupValues = { [K in keyof typeof SETUP_OPTIONS]?: K extends "no-tls" ? boolean : string }

/** Asks for whatever isn't given, and tries the models before it saves anything. */
export async function setup(home: Home, given: SetupValues, say: (text: string) => void): Promise<void> {
  for (const tool of ["ffmpeg", "openssl"]) {
    if (Bun.which(tool)) continue
    const how = process.platform === "darwin" ? `brew install ${tool}` : `sudo apt install ${tool}`
    throw new Error(`The gateway needs ${tool}. Install it, for example with \`${how}\`, and run this again.`)
  }
  if (given.prompts && !["full", "brief"].includes(given.prompts)) throw new Error("--prompts is full or brief")
  const before = home.config()
  const ask = createAsk()
  try {
    say("Which speech model? It needs an address that takes recordings the way OpenAI's does.")
    const speech = await askModel(ask, "Speech", {
      url: given["speech-url"],
      model: given["speech-model"],
      apiKey: process.env.SOOTH_SPEECH_KEY,
      before: before?.speech ?? { url: DEFAULT_SPEECH_URL, model: "", apiKey: "" },
    })
    say(`${speech.model} hears a second in ${seconds(await checkSpeech(speech))}.`)

    say("Which text model? It tidies up what was said.")
    const model = await askModel(ask, "Text", {
      url: given["text-url"],
      model: given["text-model"],
      apiKey: process.env.SOOTH_TEXT_KEY,
      before: before?.text ?? { url: DEFAULT_TEXT_URL, model: "", apiKey: "" },
    })
    say("Trying it. The first answer can take a minute.")
    const text = await tuneText(model)
    if (given.prompts) text.prompts = given.prompts as "full" | "brief"
    say(
      text.prompts === "full"
        ? `${text.model} follows Sooth's own prompts.`
        : `${text.model} is slow or gets lost with Sooth's own prompts, so it gets short ones.`,
    )

    const name = given.name ?? (await ask("What do your devices call this computer?", before?.name ?? shortHostname()))
    const address =
      given.address ?? (await ask("Where do they reach it?", before?.url ?? defaultAddress(!given["no-tls"])))
    const tls = !given["no-tls"] && (before && !given.address ? before.tls : true)
    const { url, port } = readAddress(address, tls, given.port, before)
    const config: GatewayConfig = {
      name,
      url,
      port,
      tls,
      speech,
      text,
      server: given.server ?? before?.server ?? DEFAULT_SERVER,
    }
    if (tls) {
      const certificate = readCertificate(home)
      if (!certificate || !certifies(certificate, new URL(url).hostname)) {
        createCertificate(home, new URL(url).hostname)
        if (home.links().length) say("The address is new, so make a new link for each account.")
      }
    }
    home.saveConfig(config)
  } finally {
    ask.close()
  }
}

export const seconds = (ms: number) => `${(ms / 1_000).toFixed(1)} s`

const shortHostname = () => hostname().split(".")[0]!

function defaultAddress(tls: boolean): string {
  return `${tls ? "https" : "http"}://${tailscaleName() ?? hostname()}:${DEFAULT_PORT}`
}

/** What every device in the tailnet can find, wherever it is. */
function tailscaleName(): string | null {
  const tailscale = Bun.which("tailscale") ?? "/Applications/Tailscale.app/Contents/MacOS/Tailscale"
  try {
    const { stdout } = Bun.spawnSync([tailscale, "status", "--json"], { stderr: "ignore" })
    const { Self } = JSON.parse(stdout.toString()) as { Self?: { DNSName?: string } }
    return Self?.DNSName?.replace(/\.$/, "") || null
  } catch {
    return null
  }
}

/** A proxy in front of it has another port, and maybe TLS, where the gateway itself has none. */
export function readAddress(
  typed: string,
  tls: boolean,
  givenPort: string | undefined,
  before: Pick<GatewayConfig, "url" | "port"> | null,
): { url: string; port: number } {
  const text = /^https?:\/\//.test(typed) ? typed : `${tls ? "https" : "http"}://${typed}`
  if (!URL.canParse(text)) throw new Error(`${typed} is no address`)
  const url = new URL(text)
  if (tls && url.protocol === "http:") throw new Error("An address with http needs --no-tls")
  // The URL leaves out a port that goes without saying.
  const typedPort = /^\w+:\/\/[^/]*:(\d+)(\/|$)/.exec(text)?.[1]
  const isAsBefore = url.origin === before?.url
  if (!typedPort && !givenPort && !isAsBefore) url.port = String(DEFAULT_PORT)
  const port = Number(givenPort ?? (isAsBefore ? before.port : (typedPort ?? url.port)))
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error(`${givenPort} is no port`)
  return { url: url.origin, port }
}

async function askModel(
  ask: Ask,
  kind: string,
  given: { url?: string; model?: string; apiKey?: string; before: Speech },
): Promise<Speech> {
  const { before } = given
  const url = (given.url ?? (await ask(`${kind} address`, before.url))).replace(/\/+$/, "")
  const apiKey = given.apiKey ?? before.apiKey
  if (given.model) return { url, model: given.model, apiKey }
  const models = await listModels({ url, apiKey })
  if (models?.length === 1) return { url, model: models[0]!, apiKey }
  const fallback = models && !models.includes(before.model) ? models[0] : before.model
  const list = models?.length ? `\n${models.map((model) => `  ${model}`).join("\n")}\n` : ""
  return { url, model: await ask(`${kind} model${list}`, fallback || "default"), apiKey }
}

type Ask = ((question: string, fallback: string) => Promise<string>) & { close(): void }

/** Takes the fallback when nobody is there to answer. */
function createAsk(): Ask {
  const lines = process.stdin.isTTY ? createInterface({ input: process.stdin, output: process.stderr }) : null
  const ask = async (question: string, fallback: string) =>
    (await lines?.question(`${question} [${fallback}] `))?.trim() || fallback
  return Object.assign(ask, { close: () => lines?.close() })
}
