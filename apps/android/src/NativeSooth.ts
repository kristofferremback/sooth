import { TurboModuleRegistry, type CodegenTypes, type TurboModule } from "react-native"

export interface SoothState {
  /** The account that the takes and texts on the phone belong to, also after the server refused its token. */
  email: string | null
  /** False when nobody is, or when the device was revoked. */
  signedIn: boolean
  /** The phone has the recovery key, so it can open recordings. */
  unlocked: boolean
  microphone: boolean
  notifications: boolean
  /** `off`, `on`, or `stuck` when Android has it on but broken: it has to be switched off and on again. */
  accessibility: string
  batteryExempt: boolean
  bubbleShown: boolean
  /** The Sooth keyboard is among those that someone can switch to. */
  keyboard: boolean
  /** Of the Sooth keyboard. */
  keysOnLeft: boolean
  /** The server may get to know what is on the screen. */
  readScreen: boolean
  /** With `readScreen`, it watches what it typed for words that someone corrects. */
  learns: boolean
  /** Saying "paste here" pastes. */
  pasteCopied: boolean
  /** What signing out would lose. */
  unsentTakes: number
  /** Those of them that the bubble no longer shows, and that go to the server by themselves. */
  lateTakes: number
  /** Why the server doesn't take one of them. Null when it does. */
  refusal: Refusal | null
  /** A newer version from Google Play: `NONE`, `AVAILABLE`, `COMING` while the phone gets it, or `READY`. */
  update: string
  /** What was given to `skipStep`. */
  skippedSteps: string[]
}

export interface Refusal {
  text: string
  /** What the button says, and the page on the web that it opens. */
  action: string | null
  path: string | null
}

export interface RecentText {
  id: string
  /** With the snippets in it. */
  text: string
  createdAt: number
  /** The rest is null where only the server knows it. */
  durationMs: number | null
  raw: string | null
  cleanup: string | null
}

export interface WrittenAgain {
  text: string
  raw: string
  cleanup: string
}

export interface LinkedAccount {
  userId: string
  publicKey: string
  sealedKey: string
}

export interface GatewayAnswer {
  status: number
  body: string
}

/** The part of the app that also works when the app is closed. */
export interface Spec extends TurboModule {
  /** `server` is the origin this build talks to, `commit` what it was made from, and `version` what people call it. */
  getConstants(): { server: string; commit: string; version: string }
  /** Fails while the phone can't open what is stored on it. */
  getState(): Promise<SoothState>
  /** Newest first, at most 20. */
  getRecentTexts(): Promise<RecentText[]>
  /** Something that `getState` or `getRecentTexts` tells may have changed. */
  readonly onChange: CodegenTypes.EventEmitter<void>

  /** For a take that was deleted, with null, or that has another text now. Nothing happens when it isn't there. */
  changeRecentText(id: string, text: string | null): Promise<void>

  /** What was last given to `setSeen` for this account. It is kept encrypted, and goes when someone signs out. */
  getSeen(): Promise<string | null>
  /** Nothing happens when `token` isn't the one of who is signed in. */
  setSeen(token: string, seen: string): Promise<void>

  /** `OPEN`, `INVALID` when it isn't a recovery key, or `OTHER_ACCOUNT`. The key stays on the phone until signing out. */
  unlock(userId: string, publicKey: string, recoveryKey: string): Promise<string>
  /** The JSON in a recording's base64 `payload`, and the other way around. */
  openPayload(id: string, payload: string): Promise<string>
  sealPayload(id: string, payload: string): Promise<string>
  /** What `PieceBox` in packages/crypto does. */
  pieceId(name: string): Promise<string>
  sealPiece(id: string, version: number, text: string): Promise<string>
  openPiece(id: string, version: number, sealed: string): Promise<string>

  /**
   * The recording is written out once more by the models that the account uses, with this context and these settings as
   * JSON, listening for these phrases. Saves nothing. The error has `userInfo.gateway` when those are someone's own.
   */
  runAgain(id: string, context: string, settings: string, phrases: string[]): Promise<WrittenAgain>
  stopRunningAgain(): void
  /**
   * JavaScript can't choose which certificate to trust, so this asks a gateway, which only has JSON for it. Null when it
   * can't be reached.
   */
  askGateway(
    certificate: string | null,
    method: string,
    url: string,
    authorization: string,
    body: string | null,
  ): Promise<GatewayAnswer | null>
  /** Sends the recordings that the server refused once more. */
  retryHeld(): void

  /** Null when `signedIn` is false. */
  getToken(): Promise<string | null>
  /** The server doesn't take it any more. */
  refuseToken(token: string): void
  /**
   * Also forgets the pending sign-in. With `linked` it unlocks the phone, unless that was locked for another link than
   * the one with the last `makeLinkKey`.
   */
  signIn(email: string, token: string, linked: LinkedAccount | null): Promise<void>
  /** Takes the account and all its takes and texts off the phone. Revoke the token with the server first. */
  signOut(): Promise<void>
  /** Kept encrypted, for a sign-in that goes on after the app was killed. Null when there is none. */
  getPendingSignIn(): Promise<string | null>
  /** The one-time key for the link of the next pending sign-in: packages/protocol/src/link.ts tells more. */
  makeLinkKey(): Promise<string>
  /** Null also forgets the key of its link. */
  setPendingSignIn(value: string | null): Promise<void>

  setBubbleShown(shown: boolean): void
  /** Opens Android's list of keyboards when the bubble isn't there to do it. */
  setKeyboard(on: boolean): void
  setKeysOnLeft(on: boolean): void
  setReadScreen(on: boolean): void
  setLearns(on: boolean): void
  setPasteCopied(on: boolean): void
  /** Remembers that the person doesn't want this part of the set-up. */
  skipStep(step: string): void
  /** Android's list of services, at the bubble where the phone can do that. */
  openAccessibility(): void
  /** Google Play asks whether to, and then gets it. */
  startUpdate(): void
  /** Closes the app and opens the new version. False when someone is dictating, and then nothing happens. */
  finishUpdate(): Promise<boolean>
  copy(text: string): void
  /** The text in pieces, at every place where a word can begin or end. */
  segmentsOf(text: string): string[]

  /** Which moment of this flight the stage shows now. Zero before it has begun. */
  getFlightMoment(flight: number): number
}

export default TurboModuleRegistry.getEnforcing<Spec>("Sooth")
