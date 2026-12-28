import { parseArgs, type ParseArgsConfig } from "node:util"

type Options = NonNullable<ParseArgsConfig["options"]>
type Values<O extends Options> = ReturnType<typeof parseArgs<{ options: O }>>["values"]

/** Something the user can act on. The message says what to do next, and never holds a key or token. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly code = "failed",
  ) {
    super(message)
  }
}

export class UsageError extends CliError {
  constructor(message: string) {
    super(message, "usage")
  }
}

/** The outcome as JSON, and whether it counts as a failure although there is an outcome to show. */
export interface Outcome {
  json: unknown
  failed?: boolean
}

export interface Command {
  usage: string
  help: string
  run(args: string[], print: (text: string) => void): Promise<Outcome>
}

export function command<const O extends Options>(definition: {
  usage: string
  summary: string
  example: string
  options?: O
  /** How many arguments it takes, at least and at most. */
  args?: [number, number]
  run(input: { args: string[]; values: Values<O>; print: (text: string) => void }): Promise<Outcome>
}): Command {
  const { usage, summary, example, args: [min, max] = [0, 0], run } = definition
  const options = { ...definition.options, json: { type: "boolean" } } as Options
  return {
    usage,
    help: `${summary}\n\nUsage: sooth ${usage} [--json]\nExample: ${example}`,
    async run(argv, print) {
      const { positionals, values } = parse(argv, options)
      // Doesn't repeat the argument: it could be a recovery key.
      if (positionals.length < min || positionals.length > max) {
        throw new UsageError(positionals.length < min ? "An argument is missing." : "Too many arguments.")
      }
      return run({ args: positionals, values: values as Values<O>, print })
    },
  }
}

function parse(args: string[], options: Options) {
  try {
    return parseArgs({ args, options, allowPositionals: true })
  } catch (error) {
    throw new UsageError((error as Error).message.split(/\. |\n/)[0]!.replace(/\.?$/, "."))
  }
}
