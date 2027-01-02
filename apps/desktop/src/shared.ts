import type { TakeError } from "@sooth/client"
import type { HearOptions } from "@sooth/client/hear"
import type { Heard } from "@sooth/client/runs"
import type { TidiedText } from "@sooth/protocol"

// What the app's own process and its two pages tell each other.

export const MODIFIERS = ["fn", "control", "option", "shift", "command"] as const
export type Modifier = (typeof MODIFIERS)[number]

/** Held to talk. Without a key it is the modifiers alone. */
export interface Shortcut {
  modifiers: Modifier[]
  key: { code: number; name: string } | null
}

export interface Point {
  x: number
  y: number
}

export interface Rect extends Point {
  width: number
  height: number
}

/** What has been heard so far. */
export interface Words {
  settled: string
  partial: string
  tidied: TidiedText | null
}

export type StoneView =
  | { kind: "rest" }
  /** `take` tells one from the next. */
  | { kind: "recording"; take: number; words: Words; problem: string | null }
  | { kind: "waiting" }
  | { kind: "done" }
  /** `learned` makes him happy. */
  | { kind: "notice"; text: string; action: string | null; learned: boolean }

/** How much of the words is shown while someone talks. */
export type StoneSize = "minimal" | "small" | "full"

export interface StoneState {
  view: StoneView
  /** The smallest one while it doesn't show words. */
  size: StoneSize
  /** What hears them may have none until someone has stopped talking. */
  showsWords: boolean
  /** Where the page may draw, from the middle of the window, which is where the stone rests. */
  free: Rect
  /** Nobody sees the stone yet: time to draw everything once. */
  rehearsing: boolean
}

export interface StoneBridge {
  onState(listener: (state: StoneState) => void): void
  /** Records for this take, or no longer. */
  onMicrophone(listener: (take: number | null, name: string | null) => void): void
  /** Now, and whenever one comes or goes. */
  microphones(found: Microphones): void
  /** Whether the chosen one isn't connected, so that this take is recorded with the system's. */
  missing(take: number, isMissing: boolean): void
  press(what: "start" | "finish" | "cancel" | "size" | "settings" | "act" | "closeNotice" | "closeProblem"): void
  /** The pointer has the stone, by the point on the screen where it was pressed. */
  dragStart(from: Point): void
  dragMove(): void
  dragEnd(): void
  /** 16 kHz mono s16le. */
  audio(take: number, pcm: ArrayBuffer): void
  /** No more audio comes. With an error's name when nobody asked for that. */
  audioEnded(take: number, error: string | null): void
  silenced(take: number, silenced: boolean): void
  /** What can be clicked, from the top left corner of the window. */
  touchable(shapes: Rect[]): void
  /** Nobody sees the stone until then. */
  rehearsed(): void
  /** Whether the pointer is on any of it, for systems that ask. */
  hover(over: boolean): void
  /** Whether someone is reading the notice. */
  keepNotice(keep: boolean): void
}

/** Those that are connected, by what the system calls them. */
export interface Microphones {
  names: string[]
  /** The one of them that the system would choose. */
  usual: string | null
}

export interface Prefs {
  shortcut: Shortcut
  /** By its name, or null for the one that the system chooses. */
  microphone: string | null
  size: StoneSize
  /** Or only during a take. */
  alwaysShown: boolean
  /** What is on the screen goes to the server with a take, so that it can be written to fit there. */
  readScreen: boolean
  /** "Paste here" puts what someone has copied in their text. It is only read then, and stays on this computer. */
  pasteCopied: boolean
  /** Sooth learns the names that someone corrects after it typed them. Only when it may also read the screen. */
  learns: boolean
  /** On which display the stone is, and where on it, both ways from 0 to 1. Null until someone has moved it. */
  place: { display: number; x: number; y: number } | null
  /** The newest version that a notification was about. */
  toldVersion: string | null
  /** The version that someone restarted for. When this one is still here after that, it didn't work. */
  triedVersion: string | null
}

/** What there is to choose from, with the system's choice as an empty `id`. */
export function microphoneOptions(
  chosen: string | null,
  { names, usual }: Microphones,
): { id: string; name: string; description?: string }[] {
  const isMissing = chosen !== null && !names.includes(chosen)
  return [
    { id: "", name: "System default", description: usual ?? undefined },
    ...names.map((name) => ({ id: name, name })),
    ...(isMissing ? [{ id: chosen, name: chosen, description: "Not connected" }] : []),
  ]
}

export interface SignedIn {
  userId: string
  email: string
  /** Null when the browser that let this computer in didn't have it. */
  recoveryKey: string | null
}

/** The list for that since macOS 27.3. Unlike those before, nothing puts Sooth in it but its user. */
export const OVERRIDE = "System & App Protection Override"

export interface NewVersion {
  version: string
  /** It is here already, and only needs Sooth to start again. Or else someone has to get it. */
  ready: boolean
}

/** What a click does about it. */
export const describeUpdate = ({ version, ready }: NewVersion) => (ready ? "Restart to update" : `Get Sooth ${version}`)

export interface DesktopState {
  platform: "mac" | "linux"
  version: string
  /** One that is newer than that. */
  newVersion: NewVersion | null
  server: string
  account: SignedIn | null
  /** Someone is letting this computer in. */
  linking: { url: string; code: string } | null
  /** Why that didn't work. */
  linkProblem: string | null
  allowed: { microphone: boolean; typing: boolean }
  /** What this Mac calls the list in which someone lets Sooth type. */
  typingList: string
  prefs: Prefs
  microphones: Microphones
  openAtLogin: boolean
  /** The next keys that are held together become the shortcut. */
  capturing: boolean
}

/** Where the window finds the API of someone's own models, which the app passes on. */
export const GATEWAY_PATH = "/gateway"

/** An error doesn't get from one process to the other in one piece. */
export type HearAnswer = { result: Heard } | { error: Pick<TakeError, "code" | "message" | "gateway"> }

export interface WindowBridge {
  state(): Promise<DesktopState>
  onState(listener: (state: DesktopState) => void): void
  signIn(): void
  /** The page in the browser, for someone who has closed it. */
  openLink(): void
  cancelSignIn(): void
  signOut(): Promise<void>
  /** The server doesn't know this computer any more. */
  lost(): void
  /** False when it isn't this account's key. */
  addKey(recoveryKey: string): Promise<boolean>
  allow(what: "microphone" | "typing"): void
  capture(on: boolean): void
  setPrefs(patch: Partial<Pick<Prefs, "microphone" | "alwaysShown" | "readScreen" | "pasteCopied" | "learns">>): void
  setOpenAtLogin(on: boolean): void
  openWeb(path: string): void
  /** Writes a recording out without saving it, one at a time. */
  hear(pcm: Uint8Array, options: HearOptions): Promise<HearAnswer>
  stopHearing(): void
  /** Into the new version, or to where it is when this one can’t do that itself. */
  update(): void
}
