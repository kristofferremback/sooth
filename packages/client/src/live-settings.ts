import type { Settings, SettingsPatch, WordsChange } from "@sooth/protocol"
import { changeWords } from "@sooth/protocol/models"
import type { Api } from "./api"

interface Change {
  apply(settings: Settings): Settings
  send(): Promise<Settings>
}

/**
 * The account's settings. A change shows before the server has answered, and rejects, with the old value back, when it
 * can't be saved. Fits React's `useSyncExternalStore`.
 */
export class LiveSettings {
  private pending: Change[] = []
  /** Goes up when a change is made and when it has been answered. */
  private changes = 0
  private shown: Settings
  private queue: Promise<void> = Promise.resolve()
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly api: Api,
    private saved: Settings,
  ) {
    this.shown = saved
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  get = () => this.shown

  change = (patch: SettingsPatch): Promise<void> =>
    this.save({ apply: (settings) => ({ ...settings, ...patch }), send: () => this.api.updateSettings(patch) })

  changeWords = (change: WordsChange): Promise<void> =>
    this.save({
      apply: (settings) => ({ ...settings, words: changeWords(settings.words, change) }),
      send: () => this.api.changeWords(change),
    })

  /** What the server says now, unless something changed while it was asked. */
  async refresh(asked: Promise<Settings>): Promise<void> {
    const { changes } = this
    const saved = await asked
    if (this.pending.length || changes !== this.changes) return
    this.saved = saved
    this.show()
  }

  private save(change: Change): Promise<void> {
    this.pending.push(change)
    this.changes++
    this.show()
    const saving = this.queue.then(async () => {
      try {
        this.saved = await change.send()
      } finally {
        this.pending = this.pending.filter((other) => other !== change)
        this.changes++
        this.show()
      }
    })
    this.queue = saving.catch(() => {})
    return saving
  }

  private show(): void {
    this.shown = this.pending.reduce((settings, { apply }) => apply(settings), this.saved)
    for (const listener of this.listeners) listener()
  }
}
