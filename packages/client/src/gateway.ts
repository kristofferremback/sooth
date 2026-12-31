import type { Correction, Gateway, GatewayAbout, Lesson, Prompts, TidyUpInput, TidyUpResult } from "@sooth/protocol"
import { Api, ApiRequestError, AUDIO_TIMEOUT_MS, type Dialer } from "./api"
import type { LiveSettings } from "./live-settings"
import { TakeError } from "./take-error"

/** Someone's own computer that hears and tidies up for them. */
export class GatewayApi extends Api {
  readonly name: string

  constructor({ name, url, secret }: Omit<Gateway, "certificate">, dialer?: Dialer) {
    super(url, secret, undefined, dialer)
    this.name = name
  }

  about = () => this.json<GatewayAbout>("GET", "/api/gateway")
  /** What it made of a take, which only waits there. */
  sealedRecording = (id: string) =>
    this.fetch("GET", `/api/recordings/${encodeURIComponent(id)}/sealed`, undefined, AUDIO_TIMEOUT_MS)

  protected override async fetch(...asked: Parameters<Api["fetch"]>): Promise<Uint8Array> {
    try {
      return await super.fetch(...asked)
    } catch (error) {
      const { status, code, message } = error as ApiRequestError
      throw new ApiRequestError(status, status === 401 ? "not_linked" : code, message, this.name)
    }
  }
}

/** For a take that someone's own models hear. */
export interface OwnModels {
  gateway: GatewayApi
  /** Where it is kept afterwards. */
  home: Api
  /** Only they can open what the gateway makes. */
  sealTo: { userId: string; publicKey: string }
  /** Sooth's models do it when theirs can't. */
  meanwhile: boolean
}

/** How this device gets to a gateway. */
export type Reach = (gateway: Gateway) => GatewayApi

/** What hears and tidies up for an account: Sooth's models, or their own from when they turn those on. */
export class Models {
  constructor(
    private readonly home: Api,
    private readonly settings: LiveSettings,
    private readonly sealTo: OwnModels["sealTo"],
    /** Null where no gateway can be reached, such as in a browser, which trusts no certificate that is only ours. */
    private readonly reach: Reach | null,
  ) {}

  /** For a `TakeClient`. */
  forTake(): Api | OwnModels {
    const gateway = this.gateway()
    if (!gateway) return this.home
    return { gateway, home: this.home, sealTo: this.sealTo, meanwhile: this.settings.getGateway()!.meanwhile }
  }

  tidyUp = async (asked: TidyUpInput): Promise<TidyUpResult> => (this.gateway() ?? this.home).tidyUp(asked)

  /** What the models are told when someone hasn't written their own. */
  prompts = async (): Promise<Prompts> => (this.gateway() ?? this.home).prompts()

  /** What someone's own models are called. Null when Sooth's are used. */
  about = async (): Promise<GatewayAbout | null> => (await this.gateway()?.about()) ?? null

  /** By whatever may have heard the text. */
  async learn(from: Correction): Promise<Lesson> {
    const gateway = this.gateway()
    if (!gateway) return this.home.learn(from)
    try {
      return await gateway.learn(from)
    } catch (error) {
      const isAway = error instanceof ApiRequestError && error.status === null
      if (!isAway || !this.settings.getGateway()?.meanwhile) throw error
      return this.home.learn(from)
    }
  }

  private gateway(): GatewayApi | null {
    const gateway = this.settings.getGateway()
    if (!gateway?.on) return null
    if (this.reach) return this.reach(gateway)
    throw new ApiRequestError(null, "own_models_elsewhere", "Your own models only work in the apps")
  }
}

/** What went wrong with someone's own models and what to do about it. Null when it was something else. */
export function explainOwn(error: unknown): string | null {
  if (!(error instanceof ApiRequestError || error instanceof TakeError)) return null
  const { code, gateway } = error
  if (code === "own_models_elsewhere")
    return "Your own models work in the apps for Mac, Linux and Android, not in a browser."
  if (!gateway) return null
  if (code === "unreachable")
    return `Can’t reach ${gateway}. Check that it’s on and that this device is on its network.`
  if (code === "not_linked") return `${gateway} doesn’t know this link any more. Connect it again with a new one.`
  if (code === "transcription_unavailable")
    return `The speech model on ${gateway} doesn’t answer. Check that it’s running.`
  return null
}
