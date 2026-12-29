import type { OpenedRecording, RecordingSummary } from "@sooth/protocol"
import type { Api } from "./api"

const PAGE_SIZE = 50

/** `opened` is null when the key doesn't open it. */
export type Take = Pick<RecordingSummary, "id" | "createdAt" | "durationMs"> & { opened: OpenedRecording | null }

export interface TakePagesState {
  /** Newest first. */
  takes: Take[]
  status: "more" | "loading" | "all" | "failed"
  error?: unknown
}

/** A take can be saved after a later one, so new ones go anywhere. */
function merge(takes: Take[], added: Take[]): Take[] {
  const byId = new Map([...takes, ...added].map((take) => [take.id, take]))
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
}

/** The takes that a screen lists, opened on this device. Fits React's `useSyncExternalStore`. */
export class TakePages {
  private state: TakePagesState = { takes: [], status: "more" }
  private next: string | null = null
  private loadingNew: Promise<void> | null = null
  private moreCame = false
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly api: Api,
    private readonly open: (sealed: RecordingSummary) => Promise<OpenedRecording>,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  getState = () => this.state

  loadMore = async (): Promise<void> => {
    if (this.state.status === "loading" || this.state.status === "all") return
    this.set({ status: "loading" })
    try {
      const page = await this.api.recordingPage(PAGE_SIZE, this.next)
      const opened = await this.openAll(page.recordings)
      this.next = page.next
      this.set({ takes: merge(this.state.takes, opened), status: page.next ? "more" : "all" })
    } catch (error) {
      this.set({ status: "failed", error })
    }
  }

  /** Those that were made since. Before the first page there is nothing to add them to. */
  loadNew = (): Promise<void> => {
    if (!this.next && this.state.status !== "all") return Promise.resolve()
    this.moreCame = true
    this.loadingNew ??= this.addNew().finally(() => (this.loadingNew = null))
    return this.loadingNew
  }

  async remove(id: string): Promise<void> {
    await this.api.deleteRecording(id)
    this.set({ takes: this.state.takes.filter((take) => take.id !== id) })
  }

  replace(take: Take): void {
    this.set({ takes: merge(this.state.takes, [take]) })
  }

  private async addNew(): Promise<void> {
    // The page that is on its way may be from before the latest one was saved.
    while (this.moreCame) {
      this.moreCame = false
      await this.addNewest()
    }
  }

  private async addNewest(): Promise<void> {
    const known = new Set(this.state.takes.map(({ id }) => id))
    let before: string | null = null
    do {
      const page = await this.api.recordingPage(PAGE_SIZE, before)
      const added = page.recordings.filter(({ id }) => !known.has(id))
      this.set({ takes: merge(this.state.takes, await this.openAll(added)) })
      // A page with nothing known on it means that there may be more new ones after it.
      before = added.length === page.recordings.length ? page.next : null
    } while (before)
  }

  private openAll(sealed: RecordingSummary[]): Promise<Take[]> {
    return Promise.all(
      sealed.map(async (one) => {
        const { id, createdAt, durationMs } = one
        return { id, createdAt, durationMs, opened: await this.open(one).catch(() => null) }
      }),
    )
  }

  private set(change: Partial<TakePagesState>): void {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }
}
