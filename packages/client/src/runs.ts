import type { OpenedRecording, RecordingPayload, Settings, TakeResult } from "@sooth/protocol"
import { CLEANUP_MODELS, OWN_MODEL, TRANSCRIPTION_MODELS } from "@sooth/protocol/models"
import type { Api } from "./api"
import type { LiveSettings } from "./live-settings"
import { hasPasteMark, phrasesOf } from "./snippets"
import type { TakePages } from "./take-pages"

/** A take that is being transcribed again, or was and waits for someone to choose between the two texts. */
export type Run = { state: "running" } | { state: "done"; result: TakeResult; settings: Settings; own: boolean }

/** What it says in the list. */
export const SHORT_STATE: Record<Run["state"], string> = { running: "Transcribing", done: "New text" }

/** `own` when someone's own models did it, and not Sooth's in their place. */
export type Heard = TakeResult & { own: boolean }

/** Has the server write a recording out once more, without saving anything there. */
export type WriteAgain = (
  take: OpenedRecording,
  using: { settings: Settings; phrases: string[] },
  signal: AbortSignal,
) => Promise<Heard>

/** Why the server didn't, for the codes that someone can do something about. */
export const WHY_NOT_AGAIN: Partial<Record<string, string>> = {
  free_hour_used: "You’ve used this month’s free hour. Try again next month.",
  free_budget_used: "Sooth has given away all the free time it can this month. Try again next month.",
  transcription_unavailable: "That speech-to-text model isn’t available now. Choose another one under Settings.",
  too_many_takes: "Sooth is still busy with your other recordings. Try again when they’re done.",
}

/** What to say when there is nothing to choose. */
export const NOTHING_NEW = {
  same: "It came out the same",
  nothing: "No words were heard this time, so the text stays as it was.",
}

const nameOf = (models: readonly { id: string; name: string }[], id: string) =>
  models.find((model) => model.id === id)?.name ?? id

export function describeNew({ settings, own }: Run & { state: "done" }): string {
  const { transcriptionModel, cleanupModel, cleanupLevel } = settings
  if (own) return `The new one is by your own models${cleanupLevel === "off" ? ", and not tidied up" : ""}.`
  const speech = nameOf(TRANSCRIPTION_MODELS, transcriptionModel)
  return cleanupLevel === "off"
    ? `The new one is by ${speech}, and not tidied up.`
    : `The new one is by ${speech} and ${nameOf(CLEANUP_MODELS, cleanupModel)}.`
}

/** One at a time: starting another one stops the one before. Fits React's `useSyncExternalStore`. */
export class Runs {
  private runs: ReadonlyMap<string, Run> = new Map()
  private running: AbortController | null = null
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly api: Api,
    private readonly takes: TakePages,
    private readonly settings: LiveSettings,
    private readonly seal: (id: string, payload: RecordingPayload) => Promise<string>,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  getState = () => this.runs

  /** With the settings of now. There is only something to choose when the text is a new one. */
  async start(take: OpenedRecording, write: WriteAgain): Promise<"new" | "stopped" | keyof typeof NOTHING_NEW> {
    this.stop()
    const running = new AbortController()
    this.running = running
    const settings = this.settings.get()
    this.set(take.id, { state: "running" })
    try {
      const phrases = phrasesOf(this.settings.getSnippets(), hasPasteMark(take.text))
      const { own, ...result } = await write(take, { settings, phrases }, running.signal)
      if (running.signal.aborted) return "stopped"
      const outcome = !result.raw ? "nothing" : result.text === take.text ? "same" : "new"
      this.set(take.id, outcome === "new" ? { state: "done", result, settings, own } : null)
      return outcome
    } catch (error) {
      if (running.signal.aborted) return "stopped"
      this.set(take.id, null)
      throw error
    }
  }

  stop(): void {
    this.running?.abort()
    for (const [id, { state }] of this.runs) if (state === "running") this.set(id, null)
  }

  /** The new text takes the place of the old one. This device seals it, because the server can't. */
  async keep(take: OpenedRecording, { result, settings, own }: Run & { state: "done" }): Promise<void> {
    const { words, transcriptionModel, cleanupModel, cleanupLevel } = settings
    const models = own
      ? { transcriptionModel: OWN_MODEL.id, cleanupModel: OWN_MODEL.id, cleanupLevel }
      : { transcriptionModel, cleanupModel, cleanupLevel }
    const written = { ...result, words, context: take.context }
    await this.api.replacePayload(take.id, { payload: await this.seal(take.id, written), ...models })
    this.takes.replace({ ...take, ...models, ...written })
    this.set(take.id, null)
  }

  drop(id: string): void {
    this.set(id, null)
  }

  private set(id: string, run: Run | null): void {
    const runs = new Map(this.runs)
    if (run) runs.set(id, run)
    else runs.delete(id)
    this.runs = runs
    for (const listener of this.listeners) listener()
  }
}
