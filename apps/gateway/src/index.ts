#!/usr/bin/env bun
import { parseArgs, type ParseArgsConfig } from "node:util"
import { gatewayLink } from "@sooth/protocol/gateway"
import { renderUnicodeCompact } from "uqr"
import * as autostart from "./autostart"
import { certificateBase64, readCertificate, type Certificate } from "./certificate"
import { Home, type GatewayConfig } from "./config"
import { checkSpeech, checkText } from "./probe"
import { startGateway } from "./server"
import { seconds, setup, SETUP_OPTIONS, type SetupValues } from "./setup"

const HELP = `Sooth gateway: your own models hear you, on your own computer.
How to run them: https://sooth.seer.build/own-models

  setup            Choose the models and the address, start the gateway, and link your account
  link [NAME]      Make a link for another account. The same NAME again replaces the old link
  links            List them
  unlink NAME      Take one back. Its devices are cut off at once
  check            Try the models
  start            Run it in the background, also after a restart
  stop             Stop that
  serve            Run it here

setup asks what it needs to know. To answer beforehand:
  --speech-url http://localhost:8080/v1 --speech-model NAME
  --text-url http://localhost:11434/v1 --text-model NAME
  --address desk.example.com:7717 --name "Desk"
  --no-tls         For behind a proxy that does TLS, or a network you trust. --port is then where the proxy finds it
  --prompts brief  For a small model that gets lost. full is Sooth's own
  --server URL     When your account isn't at sooth.seer.build
Keys for the models go in SOOTH_SPEECH_KEY and SOOTH_TEXT_KEY.`

const FIRST_LINK = "me"

const say = (text: string) => console.log(text)

function configured(home: Home): GatewayConfig {
  const config = home.config()
  if (!config) throw new Error("Run `sooth-gateway setup` first.")
  return config
}

/** Null without TLS. Never because it is lost, or everything would go in the open from then on. */
function certificateOf(home: Home, config: GatewayConfig): Certificate | null {
  if (!config.tls) return null
  const certificate = readCertificate(home)
  if (!certificate) throw new Error("The certificate is gone. Run `sooth-gateway setup` again and open its new link.")
  return certificate
}

function link(home: Home, name: string): void {
  const config = configured(home)
  const own = certificateOf(home, config)
  const url = gatewayLink(config.server, {
    name: config.name,
    url: config.url,
    secret: home.addLink(name),
    certificate: own && certificateBase64(own),
  })
  say(`\nOpen this link where you are signed in to Sooth, on any one of your devices. All of them have it then.
Whoever has the link can use this computer, so keep it to yourself.\n\n${url}\n`)
  const code = renderUnicodeCompact(url, { ecc: "L", border: 2 })
  const width = code.split("\n")[0]!.length
  if ((process.stdout.columns ?? 0) >= width) say(code)
  else if (process.stdout.isTTY)
    say(`For a QR code, make this window ${width} characters wide and run \`sooth-gateway link ${name}\`.`)
}

async function check(home: Home): Promise<void> {
  const { speech, text } = configured(home)
  say(`${speech.model} hears a second in ${seconds(await checkSpeech(speech))}.`)
  const { ms, isRight, said, wrote } = await checkText(text)
  say(`${text.model} took ${seconds(ms)} for “${said}”:\n  ${wrote}`)
  if (!isRight) throw new Error("That isn't right. Another model may do better.")
}

function serve(home: Home): void {
  const config = configured(home)
  const server = startGateway(config, home, { certificate: certificateOf(home, config) })
  const stop = () => void server.stop().then(() => process.exit(0))
  process.on("SIGTERM", stop)
  process.on("SIGINT", stop)
}

const commands: Record<string, (home: Home, args: string[]) => unknown> = {
  async setup(home, args) {
    const isFirst = !home.links().length
    await setup(home, options(args, SETUP_OPTIONS) as SetupValues, say)
    if (autostart.isPossible()) {
      autostart.start()
      say("The gateway is running.")
    } else {
      say("Nothing here can keep the gateway running. Run `sooth-gateway serve` yourself, also after a restart.")
    }
    if (isFirst) link(home, FIRST_LINK)
  },
  link: (home, [name = FIRST_LINK]) => link(home, name),
  links(home) {
    const links = home.links()
    for (const { name, createdAt } of links) say(`${name}  since ${new Date(createdAt).toLocaleDateString("sv-SE")}`)
    if (!links.length) say("None yet. Run `sooth-gateway link`.")
  },
  unlink(home, [name]) {
    if (!name || !home.removeLink(name)) throw new Error("There is no link with that name. See `sooth-gateway links`.")
    say(`${name} is cut off.`)
  },
  check,
  start(home) {
    configured(home)
    autostart.start()
  },
  stop: () => autostart.stop(),
  serve,
}

function options(args: string[], known: NonNullable<ParseArgsConfig["options"]>) {
  return parseArgs({ args, options: known }).values
}

const [name = "help", ...args] = process.argv.slice(2)
const run = Object.hasOwn(commands, name) ? commands[name] : undefined
if (!run) {
  say(HELP)
  process.exitCode = /^(-h|--?help|help)$/.test(name) ? 0 : 2
} else {
  try {
    await run(new Home(), args)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
