import { Api, openRecording } from "@sooth/client"
import type { LiveSettings } from "@sooth/client/live-settings"
import { DEFAULT_SETTINGS, type OpenedRecording } from "@sooth/protocol"
import { Proxy } from "../../../packages/client/test/proxy"
import { settingsOn } from "../../../packages/client/test/settings"
import { sealForLink } from "@sooth/crypto"
import { completion, FAKE_PROVIDER, OWNER, TestServer, type TestUser } from "../../server/test/test-server"
import { ONLY_MY_VOICE, TwoVoices } from "../../server/test/two-voices"

/** The app is built for this address: `-PsoothServer=http://10.0.2.2:47810`, which is this machine for an emulator. */
export const DEVICE_PORT = 47810

/** The real server with fake providers and one user, behind a connection that can fail. */
export class Backend {
  readonly email = OWNER
  private constructor(
    readonly server: TestServer,
    readonly proxy: Proxy,
    readonly user: TestUser,
    private readonly twoVoices: TwoVoices,
  ) {}

  static async start(port = 0): Promise<Backend> {
    // A held text must not time out while a slow emulator opens another app.
    const timing = { aliveMs: 50, cleanupLiveMs: 60_000, cleanupFinalMs: 60_000 }
    const twoVoices = new TwoVoices()
    const server = new TestServer({ timing, ...twoVoices.deps }, twoVoices.env)
    // Also a phone without the key has to be able to dictate.
    Object.assign(DEFAULT_SETTINGS, FAKE_PROVIDER)
    const backend = new Backend(server, new Proxy(server.baseUrl, port), await server.createUser(), twoVoices)
    const settings = await backend.settings()
    await settings.change(FAKE_PROVIDER)
    await settings.changeWords({ add: ["Threa"] })
    return backend
  }

  async recordings(): Promise<OpenedRecording[]> {
    // The user's own device may have been revoked.
    const token = await this.server.pairDevice(this.user.cookie)
    const sealed = await Array.fromAsync(new Api(this.server.baseUrl, token).recordings())
    return Promise.all(sealed.map((one) => openRecording(this.user.identity.privateKey, this.user.id, one)))
  }

  /** Cleaned-up texts wait until the function that this returns is called. */
  holdTexts(): () => void {
    const held = Promise.withResolvers<void>()
    this.server.openRouter.answer = ({ transcript }) =>
      held.promise.then(() => completion(transcript.toUpperCase()))
    return held.resolve
  }

  /** Nothing gets cleaned up, until {@link holdTexts}. */
  breakTexts(): void {
    this.server.openRouter.answer = () => new Response("no", { status: 502 })
  }

  /** The transcription service goes away in the middle of whatever it is doing. The server itself is still there. */
  breakProvider(): void {
    this.server.provider.refuse = true
    this.server.provider.crash()
  }

  /** One that the server has the key for, or one that it hasn't. */
  async useModel(available: boolean): Promise<void> {
    const transcriptionModel = available ? "deepgram/nova-3" : "elevenlabs/scribe-v3-live"
    await (await this.settings()).change({ transcriptionModel })
  }

  /** Whoever says 8000 is the user, and everyone else is the TV. */
  async onlyMyVoice(): Promise<void> {
    await (await this.settings()).change(ONLY_MY_VOICE)
  }

  async revoke(token = this.user.token): Promise<void> {
    const own = (await new Api(this.server.baseUrl, token).devices()).find(({ current }) => current)
    await this.server.request("DELETE", `/api/devices/${own!.id}`, this.user.cookie)
  }

  /** As another device of the user has them now. */
  async settings(): Promise<LiveSettings> {
    const token = await this.server.pairDevice(this.user.cookie)
    return settingsOn(this.server.baseUrl, token, this.user.identity.pieces)
  }

  /** Every device of the user, by its name. */
  async devices(): Promise<string[]> {
    const answer = await this.server.request("GET", "/api/devices", this.user.cookie)
    return ((await answer.json()) as { name: string }[]).map(({ name }) => name)
  }

  /** What someone presses in the browser. One that has the recovery key gives it to whoever has `linkKey`. */
  async answerSignIn(userCode: string, allow: boolean, linkKey: string | null = null): Promise<void> {
    const sealedKey = linkKey && (await sealForLink(linkKey, this.user.recoveryKey))
    const body = { userCode, allow, sealedKey }
    const answer = await this.server.request("POST", "/api/device/approve", this.user.cookie, body)
    if (!answer.ok) throw new Error(`The server didn't take the code: ${answer.status}`)
  }

  async stop(): Promise<void> {
    this.proxy.stop()
    await this.server.close()
    this.twoVoices.stop()
  }
}
