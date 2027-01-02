import { readFileSync } from "node:fs"
import { hostname } from "node:os"
import { Api, ApiRequestError } from "@sooth/client"
import { LinkError, linkDevice, unlockAccount, type LinkedDevice } from "@sooth/client/link-device"
import { describeOnlyMyVoice } from "@sooth/client/my-voice"
import { spokenLanguages } from "@sooth/client/listens"
import { asPhrase, readSnippet } from "@sooth/client/snippets"
import { InvalidRecoveryKeyError } from "@sooth/crypto"
import {
  CLEANUP_MODELS,
  cleanupLevelSchema,
  INSTRUCTIONS_MAX_LENGTH,
  isSamePhrase,
  tellsVoicesApart,
  TRANSCRIPTION_MODELS,
  WORD_MAX_LENGTH,
  WORDS_MAX,
  wordSchema,
  type SettingsPatch,
} from "@sooth/protocol"
import { codeOfLanguage, findLanguage } from "@sooth/protocol/languages"
import { CliError, command, UsageError } from "./command"
import {
  deleteCredentials,
  loadCredentials,
  loadSettings,
  requireKey,
  requireSession,
  saveCredentials,
  type Credentials,
} from "./session"
import { askRecoveryKey, formatTime, progress } from "./terminal"

const DEFAULT_SERVER = "https://sooth.seer.build"

export const login = command({
  usage: "login [--server URL] [--key-file PATH | --no-key]",
  summary:
    "Sign this device in from a browser on any device. A browser where Sooth is unlocked\n" +
    "also gives it your recovery key. Otherwise the key is asked for, or read from\n" +
    "--key-file or stdin. Without it (--no-key) this device can only transcribe, and\n" +
    "without your words and settings.",
  example: "sooth login --key-file ~/sooth-key.txt",
  options: { server: { type: "string" }, "key-file": { type: "string" }, "no-key": { type: "boolean" } },
  async run({ values, print }) {
    const { "key-file": keyFile, "no-key": noKey } = values
    if (keyFile !== undefined && noKey) throw new UsageError("Use either --key-file or --no-key.")
    const existing = loadCredentials()
    const server = parseServer(values.server ?? existing?.server ?? DEFAULT_SERVER)
    if (existing) await refuseWhenSignedIn(existing, server)
    // Read before the browser step, so a missing file fails at once.
    const keyFromFile = keyFile === undefined ? null : readKeyFile(keyFile)

    const storedKey = existing?.recoveryKey ?? null
    const wantsKey = !noKey && keyFromFile === null && !storedKey
    const { token, email, recoveryKey: linkedKey } = await approveDevice(new Api(server, null), wantsKey)
    const api = new Api(server, token)
    const me = await api.me()
    if (storedKey && existing!.userId !== me.id) {
      await api.revokeThisDevice()
      throw new CliError(
        `This device still has the recovery key of ${existing!.email}. ` +
          `To sign in as ${email} instead, run \`sooth logout\` first.`,
        "signed_in",
      )
    }
    const credentials: Credentials = { server, token, userId: me.id, email, recoveryKey: storedKey }
    saveCredentials(credentials)
    progress(`Signed in as ${email}.`)
    if (!me.publicKey) {
      progress(`This account has no recovery key yet. Create it at ${server}/app, then run \`sooth key\`.`)
    } else if (storedKey && (await unlockAccount(me.publicKey, storedKey).catch(() => false))) {
      progress("Your recovery key is still on this device.")
    } else if (linkedKey) {
      await addKey(credentials, me.publicKey, linkedKey)
      progress("Your browser gave this device your recovery key.")
    } else if (!noKey) {
      await addKey(credentials, me.publicKey, keyFromFile ?? (await askForKey()))
    }
    const hasKey = credentials.recoveryKey !== null
    print(hasKey ? "Ready. Try `sooth list`." : "Ready, without a recovery key. Try `sooth transcribe FILE`.")
    return { json: { server, email, hasKey } }
  },
})

export const key = command({
  usage: "key [--key-file PATH]",
  summary: "Add your recovery key to this device. It is asked for, or read from --key-file or stdin.",
  example: "sooth key --key-file ~/sooth-key.txt",
  options: { "key-file": { type: "string" } },
  async run({ values, print }) {
    const { api, credentials } = requireSession()
    const { publicKey } = await api.me()
    if (!publicKey) {
      throw new CliError(`This account has no recovery key yet. Create it at ${api.server}/app first.`, "no_public_key")
    }
    const file = values["key-file"]
    await addKey(credentials, publicKey, file === undefined ? await askForKey() : readKeyFile(file))
    print("Recovery key added.")
    return { json: { hasKey: true } }
  },
})

export const logout = command({
  usage: "logout",
  summary: "Sign this device out and delete its token and recovery key.",
  example: "sooth logout",
  async run({ print }) {
    const { api } = requireSession()
    let revoked = true
    try {
      await api.revokeThisDevice()
    } catch (error) {
      if (!(error instanceof ApiRequestError)) throw error
      revoked = error.status === 401
    }
    deleteCredentials()
    if (revoked) print("Signed out.")
    else progress(`Deleted the credentials, but couldn't reach ${api.server}. Remove this device there too.`)
    return { json: { revoked }, failed: !revoked }
  },
})

export const whoami = command({
  usage: "whoami",
  summary: "Show who is signed in, and where.",
  example: "sooth whoami",
  async run({ print }) {
    const { api, credentials } = requireSession()
    const { email, owner } = await api.me()
    const hasKey = credentials.recoveryKey !== null
    print(`${email} on ${api.server}`)
    print(hasKey ? "Recovery key: on this device" : "Recovery key: not on this device (add it with `sooth key`)")
    return { json: { email, server: api.server, owner, hasKey } }
  },
})

export const words = command({
  usage: "words [add WORD... | remove WORD...]",
  summary: "Show or change your custom words: names and terms to spell your way.",
  example: 'sooth words add Kubernetes "Ada Lovelace"',
  args: [0, WORDS_MAX + 1],
  async run({ args: [action, ...given], print }) {
    if (action && action !== "add" && action !== "remove") throw new UsageError("Use `words add` or `words remove`.")
    if (action && !given.length) throw new UsageError(`Say which words to ${action}.`)
    const parsed = wordSchema.array().safeParse(given)
    if (!parsed.success) throw new UsageError(`A word has between 1 and ${WORD_MAX_LENGTH} characters.`)
    const settings = await loadSettings(await requireKey())
    if (action === "add") {
      await settings.changeWords({ add: parsed.data })
    } else if (action === "remove") {
      const known = settings.get().words.map((word) => word.toLowerCase())
      const missing = parsed.data.find((word) => !known.includes(word.toLowerCase()))
      if (missing) throw new CliError(`"${missing}" isn't one of your words. See them with \`sooth words\`.`)
      await settings.changeWords({ remove: parsed.data })
    }
    const { words } = settings.get()
    if (words.length) print(words.join("\n"))
    else progress("No words yet. Add some with `sooth words add WORD`.")
    return { json: { words } }
  },
})

export const languages = command({
  usage: "languages [add LANGUAGE... | remove LANGUAGE...]",
  summary:
    "Show or change the languages that you speak. Sooth adds one once it has heard you speak it a few times.\n" +
    "When you add some yourself, it only listens for those.",
  example: "sooth languages add Swedish English",
  args: [0, 100],
  async run({ args: [action, ...given], print }) {
    if (action && action !== "add" && action !== "remove") {
      throw new UsageError("Use `languages add` or `languages remove`.")
    }
    if (action && !given.length) throw new UsageError(`Say which languages to ${action}.`)
    const codes = given.map((typed) => {
      const name = findLanguage(typed)
      if (!name)
        throw new UsageError(`No model lists "${typed}". See what they understand at ${DEFAULT_SERVER}/app/settings.`)
      return codeOfLanguage(name)
    })
    const settings = await loadSettings(await requireKey())
    for (const code of codes) await (action === "add" ? settings.addLanguage(code) : settings.removeLanguage(code))
    const names = spokenLanguages(settings.get()).map(({ name }) => name)
    if (names.length) print(names.join("\n"))
    else progress("None yet, so Sooth listens for any. Add yours with `sooth languages add LANGUAGE`.")
    return { json: { languages: names, only: settings.get().onlyLanguages } }
  },
})

export const snippets = command({
  usage: "snippets [add PHRASE TEXT | remove PHRASE]",
  summary:
    "Show or change your snippets: say the phrase, and Sooth writes the text.\n" +
    "Adding a phrase that you have already gives it the new text.",
  example: 'sooth snippets add "my email address" ada@example.com',
  args: [0, 3],
  async run({ args: [action, phrase, text], print }) {
    const isRight = action === "add" ? text !== undefined : action === "remove" ? phrase && text === undefined : !action
    if (!isRight) throw new UsageError("Use `snippets add PHRASE TEXT` or `snippets remove PHRASE`.")
    const settings = await loadSettings(await requireKey())
    const old = settings.getSnippets().find((snippet) => isSamePhrase(snippet.phrase, asPhrase(phrase ?? "")))
    if (action === "add") {
      const read = readSnippet({ phrase: phrase!, text: text! }, settings.getSnippets(), old)
      if ("problem" in read) throw new UsageError(read.problem)
      await settings.saveSnippet(read.snippet, old?.phrase)
    } else if (action === "remove") {
      if (!old) throw new CliError(`"${phrase}" isn't one of your snippets. See them with \`sooth snippets\`.`)
      await settings.removeSnippet(old.phrase)
    }
    const snippets = settings.getSnippets()
    for (const { phrase, text } of snippets) print(`${phrase}: ${text.replace(/\s+/g, " ")}`)
    if (!snippets.length) progress("No snippets yet. Add one with `sooth snippets add PHRASE TEXT`.")
    return { json: { snippets: snippets.map(({ phrase, text }) => ({ phrase, text })) } }
  },
})

const SETTINGS = {
  model: { field: "transcriptionModel", choices: TRANSCRIPTION_MODELS.map(({ id }) => id) },
  "only-my-voice": { field: "onlyMyVoice", choices: ["on", "off"] },
  cleanup: { field: "cleanupModel", choices: CLEANUP_MODELS.map(({ id }) => id) },
  level: { field: "cleanupLevel", choices: cleanupLevelSchema.options },
} as const
type SettingName = keyof typeof SETTINGS

export const settings = command({
  usage: "settings [model | only-my-voice | cleanup | level | instructions VALUE]",
  summary:
    "Show or change your settings.\n" +
    Object.entries(SETTINGS)
      .map(([name, { choices }]) => `  ${name.padEnd(14)}${choices.join(", ")}`)
      .join("\n") +
    '\n  instructions  how the tidy-up should write, in your own words. "" takes them away',
  example: 'sooth settings instructions "Never end with a period."',
  args: [0, 2],
  async run({ args: [name, value], print }) {
    if (name !== undefined && name !== "instructions" && !Object.hasOwn(SETTINGS, name)) {
      throw new UsageError(`Settings are ${Object.keys(SETTINGS).join(", ")}, instructions.`)
    }
    if (name !== undefined && value === undefined) throw new UsageError(`Give a value for ${name}.`)
    const patch =
      name === undefined
        ? null
        : name === "instructions"
          ? parseInstructions(value!)
          : parseSetting(name as SettingName, value!)
    const settings = await loadSettings(await requireKey())
    if (patch) await settings.change(patch)
    const current = settings.get()
    const shown = {
      ...Object.fromEntries(Object.entries(SETTINGS).map(([name, { field }]) => [name, asTyped(current[field])])),
      instructions: current.cleanupInstructions,
    }
    for (const [name, value] of Object.entries(shown)) print(`${name.padEnd(14)}${value || "none"}`)
    const gateway = settings.getGateway()
    if (gateway?.on) progress(`Your own models on ${gateway.name} do the work, so this uses no model of Sooth's.`)
    else if (current.onlyMyVoice && !tellsVoicesApart(current.transcriptionModel)) {
      progress(`only-my-voice does nothing with this model. ${describeOnlyMyVoice(current.transcriptionModel)}`)
    }
    return { json: shown }
  },
})

const asTyped = (value: string | boolean) => (typeof value === "string" ? value : value ? "on" : "off")

function parseInstructions(typed: string): SettingsPatch {
  const cleanupInstructions = typed.trim()
  if (cleanupInstructions.length > INSTRUCTIONS_MAX_LENGTH) {
    throw new UsageError(`Instructions have at most ${INSTRUCTIONS_MAX_LENGTH} characters.`)
  }
  return { cleanupInstructions }
}

/** Checks a setting as people type it, and gives it under the name that settings have it under. */
export function parseSetting(name: SettingName, value: string): SettingsPatch {
  const { field, choices } = SETTINGS[name]
  if (!(choices as readonly string[]).includes(value)) {
    throw new UsageError(`"${value}" isn't a choice for ${name}. Use one of ${choices.join(", ")}.`)
  }
  return { [field]: field === "onlyMyVoice" ? value === "on" : value }
}

export const devices = command({
  usage: "devices [revoke ID]",
  summary: "List the devices that are signed in, or sign one out.",
  example: "sooth devices revoke dev_4kq2",
  args: [0, 2],
  async run({ args: [action, id], print }) {
    if (action !== undefined && (action !== "revoke" || !id)) throw new UsageError("Use `devices revoke ID`.")
    const { api } = requireSession()
    const all = await api.devices()
    if (id) {
      const device = pickByPrefix(all, id, "dev_", "device", "sooth devices")
      if (device.current) throw new CliError("That is this device. Use `sooth logout`.")
      await api.revokeDevice(device.id)
      print(`Signed out ${device.name}.`)
      return { json: { revoked: device.id } }
    }
    for (const device of all) {
      const seen = device.lastUsedAt ? `used ${formatTime(device.lastUsedAt)}` : "never used"
      const name = device.current ? `${device.name} (this device)` : device.name
      print(`${device.id.slice(0, 12)}  ${device.kind.padEnd(7)}  ${seen}  ${name}`)
    }
    return { json: { devices: all } }
  },
})

/** Finds the one item whose ID starts with `typed`, with or without the kind in front. */
export function pickByPrefix<T extends { id: string }>(
  items: T[],
  typed: string,
  kind: string,
  what: string,
  listCommand: string,
): T {
  const prefix = typed.startsWith(kind) ? typed : kind + typed
  const found = items.filter(({ id }) => id.startsWith(prefix))
  if (found.length > 1) {
    throw new CliError(`More than one ${what} starts with ${typed}. Give more of its ID.`, "ambiguous")
  }
  if (!found[0]) throw new CliError(`No ${what} ${typed}. See their IDs with \`${listCommand}\`.`, "not_found")
  return found[0]
}

function parseServer(text: string): string {
  const url = URL.canParse(text) ? new URL(text) : null
  if (url?.protocol !== "https:" && url?.protocol !== "http:") {
    throw new UsageError("--server must be a URL such as https://sooth.example.com.")
  }
  return url.origin
}

async function refuseWhenSignedIn(existing: Credentials, server: string): Promise<void> {
  const refuse = (where: string) =>
    new CliError(`Already signed in as ${existing.email}${where}. Run \`sooth logout\` first.`, "signed_in")
  // That server may be gone, so it isn't asked.
  if (existing.server !== server) throw refuse(` on ${existing.server}`)
  try {
    await new Api(existing.server, existing.token).me()
  } catch (error) {
    if (error instanceof ApiRequestError && error.status === 401) return
    throw error
  }
  throw refuse("")
}

async function approveDevice(api: Api, wantsKey: boolean): Promise<LinkedDevice> {
  try {
    return await linkDevice(api, {
      name: hostname(),
      kind: "cli",
      wantsKey,
      show(url, code) {
        progress(`Open ${url}\nand check that it shows ${code}. Waiting...`)
        openBrowser(url)
      },
    })
  } catch (error) {
    if (!(error instanceof LinkError)) throw error
    if (error.code === "denied") throw new CliError("The request was denied in the browser.", "denied")
    throw new CliError("The code expired. Run `sooth login` again.", "expired")
  }
}

function openBrowser(url: string): void {
  const { SSH_CONNECTION, DISPLAY, WAYLAND_DISPLAY } = process.env
  const mac = process.platform === "darwin"
  if (SSH_CONNECTION || !(mac || DISPLAY || WAYLAND_DISPLAY)) return
  try {
    Bun.spawn([mac ? "open" : "xdg-open", url], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref()
  } catch {
    // The URL is already on screen.
  }
}

function readKeyFile(path: string): string {
  try {
    return readFileSync(path, "utf8")
  } catch {
    // Doesn't repeat the path: it could be the key itself.
    throw new CliError("Couldn't read the key file. Give --key-file the path of a file that holds the key.", "no_key")
  }
}

async function askForKey(): Promise<string> {
  const typed = process.stdin.isTTY ? await askRecoveryKey() : await Bun.stdin.text()
  if (typed.trim()) return typed
  throw new CliError("No recovery key given. You're signed in; add the key with `sooth key --key-file PATH`.", "no_key")
}

async function addKey(credentials: Credentials, publicKey: string, typed: string): Promise<void> {
  const recoveryKey = typed.trim()
  const matches = await unlockAccount(publicKey, recoveryKey).catch((error: unknown) => {
    if (!(error instanceof InvalidRecoveryKeyError)) throw error
    throw new CliError(`${error.message} You're signed in; try the key again with \`sooth key\`.`, "wrong_key")
  })
  if (!matches) {
    throw new CliError(
      `That recovery key belongs to another account than ${credentials.email}. ` +
        "You're signed in; add the right key with `sooth key`.",
      "wrong_key",
    )
  }
  credentials.recoveryKey = recoveryKey
  saveCredentials(credentials)
}
