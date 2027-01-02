import { spawnSync } from "node:child_process"
import { rmSync } from "node:fs"
import { hostname } from "node:os"
import { Api, ApiRequestError } from "@sooth/client"
import { accountKeys, LinkError, linkDevice, unlockAccount } from "@sooth/client/link-device"
import { LiveAccount } from "@sooth/client/live-account"
import { safeStorage } from "electron"
import * as z from "zod"
import type { DesktopState, SignedIn } from "../shared"
import { readFile, writeFile } from "./files"
import { reach } from "./gateway"
import { log } from "./log"

const RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 15_000]
const SECURITY = "/usr/bin/security"
const HANDED_OVER = "Sooth update"

const credentialsSchema = z.object({
  /** Where the token is good for. */
  server: z.string(),
  token: z.string(),
  userId: z.string(),
  email: z.string(),
  recoveryKey: z.string().nullable(),
})
type Credentials = z.infer<typeof credentialsSchema>

/** Who is signed in on this computer, with the settings they have on every device. */
export class Account {
  private credentials: Credentials | null
  private link: AbortController | null = null
  /** Null without the key. It waits for the server when that has never answered yet. */
  live: Promise<LiveAccount> | null = null
  /** What `live` has become. */
  private opened: LiveAccount | null = null
  private stopListening: (() => void) | null = null
  linking: DesktopState["linking"] = null
  linkProblem: string | null = null

  constructor(
    readonly server: string,
    private readonly path: string,
    private readonly changed: () => void,
    private readonly openLink: (url: string) => void,
  ) {
    this.credentials = this.read()
    this.connect()
  }

  get signedIn(): SignedIn | null {
    if (!this.credentials) return null
    const { userId, email, recoveryKey } = this.credentials
    return { userId, email, recoveryKey }
  }

  get showsWords(): boolean {
    return this.opened?.settings.getShowsWords() ?? true
  }

  get token(): string | null {
    return this.credentials?.token ?? null
  }

  private api(): Api {
    const { token } = this
    return new Api(this.server, token, { lost: () => token === this.token && this.lost() })
  }

  /** The computer was asleep. */
  wake(): void {
    void this.live?.then((live) => live.wake())
  }

  /** Whether they did. */
  async signIn(): Promise<boolean> {
    if (this.link) return false
    const link = new AbortController()
    this.link = link
    this.linkProblem = null
    try {
      const linked = await linkDevice(new Api(this.server, null), {
        name: hostname().replace(/\.local$/, ""),
        kind: process.platform === "darwin" ? "mac" : "linux",
        wantsKey: true,
        show: (url, code) => {
          this.linking = { url, code }
          this.changed()
          this.openLink(url)
        },
        signal: link.signal,
      })
      const api = new Api(this.server, linked.token)
      const me = await api.me()
      if (link.signal.aborted) {
        await api.revokeThisDevice()
        return false
      }
      const { token, email, recoveryKey } = linked
      this.save({ server: this.server, token, userId: me.id, email, recoveryKey })
      return true
    } catch (error) {
      if (this.link === link) this.linkProblem = explainLink(error)
      return false
    } finally {
      if (this.link === link) this.linkEnded()
    }
  }

  reopenLink(): void {
    if (this.linking) this.openLink(this.linking.url)
  }

  cancelSignIn(): void {
    this.link?.abort()
    this.linkEnded()
  }

  private linkEnded(): void {
    this.link = null
    this.linking = null
    this.changed()
  }

  /** False when it isn't this account's key. */
  async addKey(recoveryKey: string): Promise<boolean> {
    const { publicKey } = await this.api().me()
    const identity = await unlockAccount(publicKey, recoveryKey).catch(() => null)
    if (!identity || !this.credentials) return false
    this.save({ ...this.credentials, recoveryKey })
    this.changed()
    return true
  }

  async signOut(): Promise<void> {
    const api = this.api()
    this.save(null)
    this.changed()
    try {
      await api.revokeThisDevice()
    } catch (error) {
      // It stays in the list of devices, where it can be removed too.
      log("Signing out", error)
    }
  }

  lost = (): void => {
    if (!this.credentials) return
    this.save(null)
    this.linkProblem = "This computer was signed out. Sign in again to go on."
    this.changed()
  }

  private connect(): void {
    this.stopListening?.()
    this.stopListening = null
    this.live = null
    this.opened = null
    const { credentials } = this
    if (!credentials?.recoveryKey) return
    const live = this.load(credentials, credentials.recoveryKey)
    this.live = live
    live.then(
      (account) => {
        if (this.live !== live) return
        this.opened = account
        const stops = [account.listen(), account.settings.subscribe(this.changed)]
        this.stopListening = () => stops.forEach((stop) => stop())
        this.changed()
      },
      (error: unknown) => log("Loading the settings", error),
    )
  }

  private async load(credentials: Credentials, recoveryKey: string): Promise<LiveAccount> {
    const api = this.api()
    const identity = await unlockAccount((await this.persist(credentials, () => api.me())).publicKey, recoveryKey)
    if (!identity) throw new Error("The recovery key is another account's")
    return this.persist(credentials, () => LiveAccount.load(api, accountKeys(credentials.userId, identity), reach))
  }

  /** Until it works, or someone else signs in. */
  private async persist<T>(credentials: Credentials, ask: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await ask()
      } catch (error) {
        const refused = error instanceof ApiRequestError && error.status === 401
        if (refused || this.credentials !== credentials) throw error
        const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)]
        await new Promise((resolve) => setTimeout(resolve, delay))
      }
    }
  }

  /**
   * For the version that replaces this one. macOS only lets the exact app that made the key in the keychain use it, as
   * ours isn't signed with a certificate from Apple, and would ask for the password of the computer. What Apple's own
   * tool puts there, that tool can always read.
   */
  handOver(): void {
    const handedOver = Buffer.from(JSON.stringify(this.credentials)).toString("base64")
    // As a line, since others can see how a program was started.
    const line = `add-generic-password -U -s "${HANDED_OVER}" -a "${this.path}" -w ${handedOver}\n`
    const { status } = spawnSync(SECURITY, ["-i"], { input: line })
    if (status !== 0) log("Handing over who is signed in", null)
  }

  private takeOver(): void {
    if (process.platform !== "darwin") return
    const item = ["-s", HANDED_OVER, "-a", this.path]
    const { status, stdout } = spawnSync(SECURITY, ["find-generic-password", ...item, "-w"])
    if (status !== 0) return
    // Unlike using it, anyone may throw it away. The next one is this version's own.
    spawnSync(SECURITY, ["delete-generic-password", "-s", "Sooth Safe Storage"])
    try {
      this.write(credentialsSchema.nullable().parse(JSON.parse(Buffer.from(stdout.toString(), "base64").toString())))
    } catch {
      log("Taking over who is signed in", null)
    }
    spawnSync(SECURITY, ["delete-generic-password", ...item])
  }

  private read(): Credentials | null {
    this.takeOver()
    const file = readFile(this.path)
    if (!file) return null
    try {
      const credentials = credentialsSchema.parse(JSON.parse(safeStorage.decryptString(file)))
      return credentials.server === this.server ? credentials : null
    } catch {
      // Without what went wrong, which can quote the file.
      log("Reading who is signed in", null)
      return null
    }
  }

  private save(credentials: Credentials | null): void {
    this.credentials = credentials
    this.write(credentials)
    this.connect()
  }

  private write(credentials: Credentials | null): void {
    if (credentials) writeFile(this.path, safeStorage.encryptString(JSON.stringify(credentials)))
    else rmSync(this.path, { force: true })
  }
}

function explainLink(error: unknown): string {
  if (error instanceof LinkError) {
    return error.code === "denied"
      ? "Someone said no in the browser. Sign in again if that was a mistake."
      : "That took too long, and the code doesn’t work any more. Sign in again."
  }
  if (error instanceof ApiRequestError && error.status === null) {
    return "Can’t reach Sooth. Check your connection and try again."
  }
  log("Signing in", error)
  return "Something went wrong. Try again in a moment."
}
