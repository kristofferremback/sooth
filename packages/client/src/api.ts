import type {
  ApiError,
  Correction,
  Device,
  DeviceAnswer,
  DevicePoll,
  DeviceRequest,
  DeviceStart,
  Invite,
  LatestVersion,
  Lesson,
  Me,
  NewPasskey,
  NewPayload,
  NewPiece,
  PersonUsage,
  Passkey,
  Pieces,
  Prompts,
  RecordingPage,
  RecordingSummary,
  RequestKind,
  TidyUpInput,
  TidyUpResult,
  Waiting,
} from "@sooth/protocol"
// By itself, so that the Android app doesn't have to load the schemas.
import { USER_HEADER, USER_PARAM } from "@sooth/protocol/headers"

const TIMEOUT_MS = 15_000
/** An hour of audio is 14 MB. */
export const AUDIO_TIMEOUT_MS = 5 * 60_000
/** A long text is tidied up piece by piece. Learning lets whatever is dictated go first. */
const TIDY_UP_TIMEOUT_MS = 120_000

const isReactNative = (globalThis as { navigator?: { product?: string } }).navigator?.product === "ReactNative"

export class ApiRequestError extends Error {
  constructor(
    /** Null when the server couldn't be reached. */
    readonly status: number | null,
    readonly code: string,
    message: string,
    /** Whose answer it is, or isn't, when that is someone's own computer. */
    readonly gateway: string | null = null,
  ) {
    super(message)
  }
}

export interface Visit {
  /** The account that a page in a browser shows, once it knows. */
  userId?: string
  /** Called when any request finds that this device is signed out, or a browser signed in to another account. */
  lost(reason: "signed_out" | "account_changed"): void
}

/** How requests get out, for whoever has to trust a certificate that others don't. */
export interface Dialer {
  fetch(url: string, init: RequestInit): Promise<Response>
  openSocket(url: string, headers: Record<string, string>): WebSocket
}

export const DIALER: Dialer = {
  fetch: (url, init) => fetch(url, init),
  openSocket(url, headers) {
    // Only a browser has no way to send headers. Bun and Node take them second, React Native third.
    const Socket = WebSocket as unknown as new (url: string, ...rest: unknown[]) => WebSocket
    return isReactNative ? new Socket(url, undefined, { headers }) : new Socket(url, { headers })
  },
}

export class Api {
  /** `server` is an origin, such as https://sooth.example.com. */
  constructor(
    readonly server: string,
    /** Null in a browser, which has a cookie instead. */
    readonly token: string | null,
    private readonly visit?: Visit,
    private readonly dialer = DIALER,
  ) {}

  /** Of the apps that can be downloaded. */
  latestVersion = () => this.json<LatestVersion>("GET", "/api/latest-version")

  /** To this address. The browser that asked is the only one that can use it. */
  sendCode = (email: string) => this.request("POST", "/api/sign-in/code", { email })
  /** Signs the browser in. */
  enterCode = (code: string) => this.request("POST", "/api/sign-in", { code })

  me = () => this.json<Me>("GET", "/api/me")
  setPublicKey = (publicKey: string) => this.request("PUT", "/api/me/public-key", { publicKey })
  /** The account with everything in it, for good. */
  deleteAccount = () => this.request("DELETE", "/api/me")
  logout = () => this.request("POST", "/api/logout")

  /** Those that changed after that number. */
  pieces = (after = 0) => this.json<Pieces>("GET", `/api/pieces?${new URLSearchParams({ after: `${after}` })}`)
  writePiece = (id: string, next: NewPiece) => this.request("PUT", `/api/pieces/${id}`, next)

  startDevice = (name: string, kind: RequestKind) =>
    this.json<DeviceStart>("POST", "/api/device/start", { name, kind })
  pollDevice = (deviceCode: string) => this.json<DevicePoll>("POST", "/api/device/poll", { deviceCode })
  devices = () => this.json<Device[]>("GET", "/api/devices")
  revokeDevice = (id: string) => this.remove(`/api/devices/${encodeURIComponent(id)}`)
  /** Signs out the device that asks. */
  async revokeThisDevice(): Promise<void> {
    const current = (await this.devices()).find((device) => device.current)
    if (current) await this.revokeDevice(current.id)
  }
  deviceRequest = (userCode: string) =>
    this.json<DeviceRequest>("GET", `/api/device/request?${new URLSearchParams({ code: userCode })}`)
  answerDevice = (answer: DeviceAnswer) => this.request("POST", "/api/device/approve", answer)

  passkeys = () => this.json<Passkey[]>("GET", "/api/passkeys")
  addPasskey = (passkey: NewPasskey) => this.request("POST", "/api/passkeys", passkey)
  deletePasskey = (id: string) => this.remove(`/api/passkeys/${encodeURIComponent(id)}`)

  invites = () => this.json<Invite[]>("GET", "/api/invites")
  waitlist = () => this.json<Waiting[]>("GET", "/api/waitlist")
  leaveWaitlist = (id: string) => this.request("DELETE", `/api/waitlist/${encodeURIComponent(id)}`)
  createInvite = (email: string) => this.json<Invite>("POST", "/api/invites", { email })
  deleteInvite = (token: string) => this.request("DELETE", `/api/invites/${encodeURIComponent(token)}`)

  /** An owner gets everyone's, anyone else their own. */
  usage = (from: number, to: number) =>
    this.json<PersonUsage[]>("GET", `/api/usage?${new URLSearchParams({ from: `${from}`, to: `${to}` })}`)

  tidyUp = (asked: TidyUpInput) =>
    this.json<TidyUpResult>("POST", "/api/tidy-up", asked, TIDY_UP_TIMEOUT_MS)

  learn = (from: Correction) => this.json<Lesson>("POST", "/api/learn", from, TIDY_UP_TIMEOUT_MS)

  prompts = () => this.json<Prompts>("GET", "/api/prompts")

  recording = (id: string) => this.json<RecordingSummary>("GET", `/api/recordings/${encodeURIComponent(id)}`)
  /** One that a gateway made and sealed. It may be there already. */
  addRecording = (id: string, sealed: Uint8Array) =>
    this.fetch("PUT", `/api/recordings/${encodeURIComponent(id)}`, sealed, AUDIO_TIMEOUT_MS)
  deleteRecording = (id: string) => this.remove(`/api/recordings/${encodeURIComponent(id)}`)
  replacePayload = (id: string, next: NewPayload) =>
    this.request("PUT", `/api/recordings/${encodeURIComponent(id)}/payload`, next)
  sealedAudio = (id: string) =>
    this.fetch("GET", `/api/recordings/${encodeURIComponent(id)}/audio`, undefined, AUDIO_TIMEOUT_MS)

  recordingPage(limit: number, before: string | null = null): Promise<RecordingPage> {
    const query = new URLSearchParams({ limit: String(limit), ...(before && { before }) })
    return this.json<RecordingPage>("GET", `/api/recordings?${query}`)
  }

  /** Newest first, fetched a page at a time as they are read. */
  async *recordings(pageSize = 200): AsyncGenerator<RecordingSummary> {
    let before: string | null = null
    do {
      const page: RecordingPage = await this.recordingPage(pageSize, before)
      yield* page.recordings
      before = page.next
    } while (before)
  }

  /** `path` starts with a slash. */
  openSocket(path: string): WebSocket {
    const url = this.server.replace(/^http/, "ws") + path
    if (!this.token) return new WebSocket(`${url}?${new URLSearchParams({ [USER_PARAM]: this.visit?.userId ?? "" })}`)
    return this.dialer.openSocket(url, { authorization: `Bearer ${this.token}` })
  }

  protected async json<T>(method: string, path: string, body?: object, timeoutMs?: number): Promise<T> {
    return JSON.parse(new TextDecoder().decode(await this.fetch(method, path, body, timeoutMs))) as T
  }

  private async request(method: string, path: string, body?: object): Promise<void> {
    await this.fetch(method, path, body)
  }

  /** Also done when it was gone already: someone may have done the same on another device. */
  private async remove(path: string): Promise<void> {
    try {
      await this.request("DELETE", path)
    } catch (error) {
      if (!(error instanceof ApiRequestError && error.code === "not_found")) throw error
    }
  }

  protected async fetch(method: string, path: string, body?: object, timeoutMs = TIMEOUT_MS): Promise<Uint8Array> {
    const headers: Record<string, string> = {}
    if (this.token) headers.authorization = `Bearer ${this.token}`
    if (this.visit?.userId) headers[USER_HEADER] = this.visit.userId
    const isBytes = body instanceof Uint8Array
    if (body && !isBytes) headers["content-type"] = "application/json"
    const signal = AbortSignal.timeout(timeoutMs)
    let response: Response
    let bytes: Uint8Array
    try {
      const init = { method, headers, body: isBytes ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body), signal }
      response = await this.dialer.fetch(this.server + path, init)
      bytes = new Uint8Array(await response.arrayBuffer())
    } catch {
      throw new ApiRequestError(null, "unreachable", `Couldn't reach ${this.server}`)
    }
    if (response.ok) return bytes
    const error = readError(bytes)
    if (response.status === 401) this.visit?.lost("signed_out")
    if (error?.code === "account_changed") this.visit?.lost("account_changed")
    const message = error?.message ?? `${this.server} answered ${response.status}`
    throw new ApiRequestError(response.status, error?.code ?? "bad_response", message)
  }
}

/** Something between here and the server may answer with a page instead. */
function readError(body: Uint8Array): ApiError["error"] | null {
  try {
    return (JSON.parse(new TextDecoder().decode(body)) as Partial<ApiError>).error ?? null
  } catch {
    return null
  }
}
