import type {
  ApiError,
  Device,
  DevicePoll,
  DeviceKind,
  DeviceStart,
  Me,
  RecordingPage,
  RecordingSummary,
  Settings,
  SettingsPatch,
} from "@sooth/protocol"

export class ApiRequestError extends Error {
  constructor(
    /** Null when the server couldn't be reached. */
    readonly status: number | null,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export class Api {
  /** `server` is an origin, such as https://sooth.example.com. */
  constructor(
    readonly server: string,
    readonly token: string | null,
  ) {}

  me = () => this.json<Me>("GET", "/api/me")
  updateSettings = (patch: SettingsPatch) => this.json<Settings>("PATCH", "/api/settings", patch)

  startDevice = (name: string, kind: DeviceKind) =>
    this.json<DeviceStart>("POST", "/api/device/start", { name, kind })
  pollDevice = (deviceCode: string) => this.json<DevicePoll>("POST", "/api/device/poll", { deviceCode })
  devices = () => this.json<Device[]>("GET", "/api/devices")
  revokeDevice = (id: string) => this.request("DELETE", `/api/devices/${encodeURIComponent(id)}`)

  recording = (id: string) => this.json<RecordingSummary>("GET", `/api/recordings/${encodeURIComponent(id)}`)
  deleteRecording = (id: string) => this.request("DELETE", `/api/recordings/${encodeURIComponent(id)}`)
  async sealedAudio(id: string): Promise<Uint8Array> {
    const response = await this.request("GET", `/api/recordings/${encodeURIComponent(id)}/audio`)
    return new Uint8Array(await response.arrayBuffer())
  }

  /** Newest first, fetched a page at a time as they are read. */
  async *recordings(pageSize = 200): AsyncGenerator<RecordingSummary> {
    let before: string | null = null
    do {
      const query: string = new URLSearchParams({ limit: String(pageSize), ...(before && { before }) }).toString()
      const page: RecordingPage = await this.json<RecordingPage>("GET", `/api/recordings?${query}`)
      yield* page.recordings
      before = page.next
    } while (before)
  }

  private async json<T>(method: string, path: string, body?: object): Promise<T> {
    return (await (await this.request(method, path, body)).json()) as T
  }

  private async request(method: string, path: string, body?: object): Promise<Response> {
    const headers: Record<string, string> = {}
    if (this.token) headers.authorization = `Bearer ${this.token}`
    if (body) headers["content-type"] = "application/json"
    let response: Response
    try {
      response = await fetch(this.server + path, { method, headers, body: body && JSON.stringify(body) })
    } catch {
      throw new ApiRequestError(null, "unreachable", `Couldn't reach ${this.server}`)
    }
    if (response.ok) return response
    const { error } = ((await response.json().catch(() => null)) ?? {}) as Partial<ApiError>
    const message = error?.message ?? `${this.server} answered ${response.status}`
    throw new ApiRequestError(response.status, error?.code ?? "bad_response", message)
  }
}
