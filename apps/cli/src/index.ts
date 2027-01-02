#!/usr/bin/env bun
import { ApiRequestError } from "@sooth/client"
import { devices, key, languages, login, logout, settings, snippets, whoami, words } from "./account"
import { CliError, UsageError, type Command } from "./command"
import { audio, list, remove, search, show } from "./recordings"
import { clearLive } from "./terminal"
import { compare, transcribe } from "./transcribe"

const commands: Record<string, Command> = {
  login,
  key,
  logout,
  whoami,
  transcribe,
  list,
  search,
  show,
  audio,
  delete: remove,
  compare,
  words,
  languages,
  snippets,
  settings,
  devices,
}

const HELP = `Transcription with a cute rock. Your recordings are encrypted with a key only you have.

Usage: sooth COMMAND

${Object.values(commands)
  .map(({ usage }) => `  ${usage}`)
  .join("\n")}

Run \`sooth COMMAND --help\` for more. Every command takes --json.
Example: sooth transcribe memo.m4a`

function toCliError(error: unknown): CliError {
  if (error instanceof CliError) return error
  if (error instanceof ApiRequestError) {
    if (error.status === 401) return new CliError("This device is signed out. Run `sooth login`.", "unauthorized")
    const next = error.status === null ? "Check the address and your connection, then try again." : ""
    return new CliError(`${error.message.replace(/\.$/, "")}. ${next}`.trim(), error.code)
  }
  return new CliError(`Something went wrong: ${error instanceof Error ? error.message : String(error)}`, "internal")
}

/** Resolves once it is written, so that nothing is cut off when stdout is a pipe. */
const write = (text: string) => new Promise<void>((resolve) => process.stdout.write(`${text}\n`, () => resolve()))

async function main(argv: string[]): Promise<number> {
  const [name = "--help", ...args] = argv
  if (name === "--help" || name === "-h" || name === "help") {
    await write(HELP)
    return 0
  }
  const flags = args.includes("--") ? args.slice(0, args.indexOf("--")) : args
  const json = flags.includes("--json")
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined
  if (command && (flags.includes("--help") || flags.includes("-h"))) {
    await write(command.help)
    return 0
  }
  try {
    if (!command) throw new UsageError("There is no such command. Run `sooth --help`.")
    const outcome = await command.run(args, (text) => {
      if (!json) void write(text)
    })
    if (json) await write(JSON.stringify(outcome.json, null, 2))
    return outcome.failed ? 1 : 0
  } catch (thrown) {
    clearLive()
    const error = toCliError(thrown)
    process.stderr.write(`${error.message}\n`)
    const usage = error instanceof UsageError
    if (usage && command) process.stderr.write(`Usage: sooth ${command.usage}\n`)
    if (json) await write(JSON.stringify({ error: { code: error.code, message: error.message } }, null, 2))
    return usage ? 2 : 1
  }
}

process.exitCode = await main(process.argv.slice(2))
// A gateway that doesn't answer would keep the program going for minutes. One that does gets to clean up.
setTimeout(() => process.exit(), 3_000).unref()
