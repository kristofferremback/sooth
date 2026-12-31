import type { LiveAccount } from "@sooth/client/live-account"
import { TypedText, type Change } from "@sooth/client/typed-text"
import type { Screen } from "./helper"
import { log } from "./log"

const LOOK_EVERY_MS = 500
const LOOK_WITHIN_MS = 300
/** An app may take a moment to show what was pasted. */
const THERE_WITHIN_MS = 1_500
const LOOK_FOR_MS = 3 * 60_000

type Account = Pick<LiveAccount, "models" | "settings">

/** Watches the last text that Sooth typed for words that someone corrects, and learns those that no machine could know. */
export class Learning {
  /** Of the text that is watched now. */
  private watch: AbortController | null = null

  constructor(
    private readonly read: (withinMs: number) => Promise<Screen>,
    private readonly allowed: () => boolean,
    private readonly learned: (word: string, undo: () => void) => void,
  ) {}

  /** Until it is sent, the cursor goes somewhere else, or `stop`. */
  async follow(text: string, account: Account): Promise<void> {
    this.stop()
    if (!this.allowed() || account.settings.get().cleanupLevel === "off") return
    const { signal } = (this.watch = new AbortController())
    const startedAt = performance.now()
    let typed: TypedText | null = null
    for (;;) {
      const screen = await this.read(LOOK_WITHIN_MS)
      const field = { before: screen.before, after: screen.selected + screen.after }
      const ms = performance.now() - startedAt
      const over = signal.aborted || ms > LOOK_FOR_MS
      if (typed) {
        // Without an app, there was no answer in time.
        if (!this.allowed()) return
        const changes = over ? null : screen.app ? typed.look(field, ms) : []
        for (const change of changes ?? typed.left()) void this.learn(change, account)
        if (!changes) return
      } else {
        typed = screen.secure ? null : TypedText.find(text, field)
        if (!typed && (over || !this.allowed() || ms > THERE_WITHIN_MS)) return
      }
      await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS))
    }
  }

  stop(): void {
    this.watch?.abort()
  }

  private async learn(change: Change, { models, settings }: Account): Promise<void> {
    try {
      const { cleanupModel, learnPrompt } = settings.get()
      const { word, heard } = await models.learn({ ...change, cleanupModel, learnPrompt })
      if (!word) return
      const undo = await settings.learn(word, heard)
      this.learned(word, () => void undo().catch((error) => log("Forgetting a word", error)))
    } catch (error) {
      // They already have what they wrote, so nobody has to hear about it.
      log("Learning a word", error)
    }
  }
}
