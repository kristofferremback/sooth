import type { OpenedRecording, RecordingSummary, SettingsPatch } from "@sooth/protocol"
import { ApiRequestError, type Api } from "./api"
import type { Models } from "./gateway"
import type { LiveSettings } from "./live-settings"
import { fillIn, hasPasteMark, phrasesOf } from "./snippets"

/** Without any that someone pinned, it is their latest ones. */
const LATEST = 3

export const NOTHING_TO_TRY = "Say something first. Then you can try your instructions on it."
export const PIN_LABEL = "Try your instructions on this"
export const ABOUT_LATEST = "These are your latest. To try others, pin them in History."

/** A recording as it was written, and what other instructions make of it. */
export interface Try {
  id: string
  createdAt: number
  before: string
  /** Null until it is there. */
  after: string | null
  failed: boolean
}

/** Something about the tidy-up that isn't saved. */
export type TriedChange = Pick<SettingsPatch, "cleanupInstructions" | "tidyUpPrompt">

export interface TriesState {
  /** What was tried, or null for nothing. */
  change: TriedChange | null
  busy: boolean
  tries: Try[]
}

const NOTHING: TriesState = { change: null, busy: false, tries: [] }

/** Tries instructions, or a prompt, on some recordings before they are saved. Fits React's `useSyncExternalStore`. */
export class Tries {
  private state = NOTHING
  /** What the latest start began with. */
  private started = NOTHING
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly api: Api,
    private readonly settings: LiveSettings,
    private readonly models: Models,
    private readonly open: (sealed: RecordingSummary) => Promise<OpenedRecording>,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  getState = () => this.state

  /** What comes back from an earlier start isn't shown any more. Throws when none of it worked. */
  async start(tried: TriedChange): Promise<"none" | void> {
    const started: TriesState = { change: tried, busy: true, tries: [] }
    this.started = started
    this.set(started)
    const isLatest = () => this.started === started
    const change = (change: Partial<TriesState>) => isLatest() && this.set({ ...this.state, ...change })
    try {
      const takes = await this.examples()
      if (!takes.length) {
        if (isLatest()) this.clear()
        return "none"
      }
      const snippets = this.settings.getSnippets()
      const fill = (text: string) => fillIn(text, snippets)
      change({
        tries: takes.map(({ id, createdAt, text }) => ({
          id,
          createdAt,
          before: fill(text),
          after: null,
          failed: false,
        })),
      })
      const settings = { ...this.settings.get(), ...tried }
      const errors = await Promise.all(
        takes.map(async ({ id, raw, text, context }) => {
          const finish = (result: Partial<Try>) =>
            change({ tries: this.state.tries.map((one) => (one.id === id ? { ...one, ...result } : one)) })
          try {
            const phrases = phrasesOf(snippets, hasPasteMark(text))
            const answer = await this.models.tidyUp({ raw, context, phrases, settings })
            finish(answer.cleanup === "failed" ? { failed: true } : { after: fill(answer.text) })
            return null
          } catch (error) {
            finish({ failed: true })
            return error
          }
        }),
      )
      if (errors.every((error) => error !== null)) throw errors[0]
      change({ busy: false })
    } catch (error) {
      if (!isLatest()) return
      this.clear()
      throw error
    }
  }

  clear(): void {
    this.started = NOTHING
    this.set(NOTHING)
  }

  private async examples(): Promise<OpenedRecording[]> {
    const pinned = this.settings.getExamples()
    const found = await Promise.all(
      pinned.map((id) => this.api.recording(id).catch((error: unknown) => this.gone(id, error))),
    )
    const examples = await this.openAll(found.filter((one) => one !== null))
    if (examples.length) return examples
    return this.openAll((await this.api.recordingPage(LATEST)).recordings)
  }

  /** Someone deleted the recording, maybe on a device that doesn't know about examples. */
  private gone(id: string, error: unknown): null {
    if (!(error instanceof ApiRequestError && error.code === "not_found")) throw error
    void this.settings.removeExample(id).catch(() => {})
    return null
  }

  private async openAll(sealed: RecordingSummary[]): Promise<OpenedRecording[]> {
    const opened = await Promise.all(sealed.map((one) => this.open(one).catch(() => null)))
    return opened.filter((one) => one !== null)
  }

  private set(state: TriesState): void {
    this.state = state
    for (const listener of this.listeners) listener()
  }
}
