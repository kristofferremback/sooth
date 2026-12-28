import { TurboModuleRegistry, type CodegenTypes, type TurboModule } from "react-native"

export interface SoothState {
  /** The account that the takes and texts on the phone belong to, also after the server refused its token. */
  email: string | null
  /** False when nobody is, or when the device was revoked. */
  signedIn: boolean
  microphone: boolean
  notifications: boolean
  /** `off`, `on`, or `stuck` when Android has it on but broken: it has to be switched off and on again. */
  accessibility: string
  batteryExempt: boolean
  bubbleShown: boolean
  /** What signing out would lose. */
  unsentTakes: number
  /** Those of them that the bubble no longer shows, and that go to the server by themselves. */
  lateTakes: number
  /** Why the server doesn't take one of them. Null when it does. */
  refusal: Refusal | null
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
  text: string
  createdAt: number
}

/** The part of the app that also works when the app is closed. */
export interface Spec extends TurboModule {
  /** `server` is the origin this build talks to. */
  getConstants(): { server: string }
  /** Fails while the phone can't open what is stored on it. */
  getState(): Promise<SoothState>
  /** Newest first, at most 20. */
  getRecentTexts(): Promise<RecentText[]>
  /** Something that `getState` or `getRecentTexts` tells may have changed. */
  readonly onChange: CodegenTypes.EventEmitter<void>

  /** Null when `signedIn` is false. */
  getToken(): Promise<string | null>
  /** Also forgets the pending sign-in. */
  signIn(email: string, token: string): Promise<void>
  /** Takes the account and all its takes and texts off the phone. Revoke the token with the server first. */
  signOut(): Promise<void>
  /** Kept encrypted, for a sign-in that goes on after the app was killed. Null when there is none. */
  getPendingSignIn(): Promise<string | null>
  setPendingSignIn(value: string | null): Promise<void>

  setBubbleShown(shown: boolean): void
  /** Remembers that the person doesn't want this part of the set-up. */
  skipStep(step: string): void
  copy(text: string): void
  /** Opens Android's own question. */
  askForBatteryExemption(): void
}

export default TurboModuleRegistry.getEnforcing<Spec>("Sooth")
