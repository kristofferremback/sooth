import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { Api } from "@sooth/client"
import { Models } from "@sooth/client/gateway"
import { accountKeys } from "@sooth/client/link-device"
import { LiveSettings } from "@sooth/client/live-settings"
import { identityFromRecoveryKey, type Identity } from "@sooth/crypto"
import { z } from "zod"
import { CliError } from "./command"
import { reach } from "./gateway"

const credentialsSchema = z.object({
  server: z.url(),
  token: z.string().regex(/^sooth_[\w-]+$/),
  userId: z.string(),
  email: z.string(),
  recoveryKey: z.string().nullable(),
})
export type Credentials = z.infer<typeof credentialsSchema>

const directory = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "sooth")
const path = join(directory, "credentials.json")

export function loadCredentials(): Credentials | null {
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw new CliError(`Couldn't read ${path}. Check its permissions.`)
  }
  try {
    return credentialsSchema.parse(JSON.parse(text))
  } catch {
    // Without the parser's message, which can quote the file.
    throw new CliError(`${path} is damaged. Delete it and run \`sooth login\`.`)
  }
}

export function saveCredentials(credentials: Credentials): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  chmodSync(directory, 0o700)
  const temporary = `${path}.${process.pid}`
  writeFileSync(temporary, `${JSON.stringify(credentials, null, 2)}\n`, { mode: 0o600, flag: "wx" })
  renameSync(temporary, path)
}

export function deleteCredentials(): void {
  rmSync(path, { force: true })
}

export interface Session {
  api: Api
  credentials: Credentials
}

export function requireSession(): Session {
  const credentials = loadCredentials()
  if (!credentials) throw new CliError("You're not signed in. Run `sooth login`.", "signed_out")
  return { api: new Api(credentials.server, credentials.token), credentials }
}

export interface UnlockedSession extends Session {
  userId: string
  identity: Identity
}

export async function requireKey(): Promise<UnlockedSession> {
  const session = await unlock(requireSession())
  if (!session) throw new CliError("This needs your recovery key. Add it with `sooth key`.", "no_key")
  return session
}

/** Null on a device without the recovery key. */
export async function unlock(session: Session): Promise<UnlockedSession | null> {
  const { recoveryKey, userId } = session.credentials
  return recoveryKey ? { ...session, userId, identity: await identityFromRecoveryKey(recoveryKey) } : null
}

export async function loadSettings({ api, identity }: UnlockedSession): Promise<LiveSettings> {
  return (await LiveSettings.load(api, identity.pieces)).settings
}

export const modelsOf = ({ api, userId, identity }: UnlockedSession, settings: LiveSettings): Models =>
  new Models(api, settings, accountKeys(userId, identity).sealTo, reach)

/** Those that someone chooses by name are Sooth's, which hear nothing while someone's own do the work. */
export function refuseSoothsModels(settings: LiveSettings): void {
  const gateway = settings.getGateway()
  if (!gateway?.on) return
  throw new CliError(
    `Your own models on ${gateway.name} do the work, so you can't choose Sooth's. Turn yours off in the settings first.`,
    "own_models",
  )
}
