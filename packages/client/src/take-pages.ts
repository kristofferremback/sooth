import type { OpenedRecording, RecordingSummary } from "@sooth/protocol"
import type { Api } from "./api"

const PAGE_SIZE = 50

/** `opened` is null when the key doesn't open it. */
export type Take = Pick<RecordingSummary, "id" | "createdAt" | "durationMs" | "number"> & { opened: OpenedRecording | null }

export interface TakePagesState {
  /** Newest first. */
  takes: Take[]
  status: "more" | "loading" | "all" | "failed"
  error?: unknown
}

/** A take can be saved after a later one, so new ones go anywhere. Of two versions the latest one stays. */
function merge(takes: Take[], added: Take[]): Take[] {
  const byId = new Map(takes.map((take) => [take.id, take]))
  for (const take of added) if (take.number >= (byId.get(take.id)?.number ?? 0)) byId.set(take.id, take)
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
}

/** The takes that a screen lists, opened on this device: a page at a time, and from then on what changes. Fits React's `useSyncExternalStore`. */
export class TakePages {
  private state: TakePagesState
  private next: string | null = null
  /** A page that was asked for before may still have them. */
  private readonly deleted = new Set<string>()
  /** What changed while a page was on its way. It may be on that page as it was before. */
  private changed: Take[] = []
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly api: Api,
    private readonly open: (sealed: RecordingSummary) => Promise<OpenedRecording>,
    /** What the device kept of them, until the first page takes its place. */
    kept: Take[] = [],
    /** Changes are sent from here on. */
    private readonly ready = async () => {},
  ) {
    this.state = { takes: kept, status: "more" }
  }

  kept = (): Take[] => this.state.takes.slice(0, PAGE_SIZE)

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  getState = () => this.state

  loadMore = async (): Promise<void> => {
    if (this.state.status === "loading" || this.state.status === "all") return
    this.set({ status: "loading" })
    try {
      await this.ready()
      const page = await this.api.recordingPage(PAGE_SIZE, this.next)
      const opened = await this.openAll(page.recordings)
      const takes = opened.filter(({ id }) => !this.deleted.has(id))
      const onPage = new Set(takes.map(({ id }) => id))
      const listed = this.next ? this.state.takes : this.state.takes.filter(({ id }) => onPage.has(id))
      this.next = page.next
      this.set({ takes: merge(listed, takes), status: page.next ? "more" : "all" })
      this.add(this.changed)
      this.changed = []
    } catch (error) {
      this.set({ status: "failed", error })
    }
  }

  async remove(id: string): Promise<void> {
    await this.api.deleteRecording(id)
    this.forget(id)
  }

  /** This device has given it another text. */
  replace(opened: OpenedRecording): void {
    const { id, createdAt, durationMs, number } = opened
    this.add([{ id, createdAt, durationMs, number, opened }])
  }

  /** New ones, and those that have another text now. */
  async receive(sealed: RecordingSummary[]): Promise<void> {
    const opened = await this.openAll(sealed)
    if (this.state.status === "loading") this.changed.push(...opened)
    this.add(opened)
  }

  private add(changed: Take[]): void {
    // An older one would stand out before those between it and the others are there. Its page brings it.
    const last = this.state.status !== "all" && this.state.takes.at(-1)
    const takes = changed.filter(({ id, createdAt }) => !this.deleted.has(id) && !(last && createdAt < last.createdAt))
    if (takes.length) this.set({ takes: merge(this.state.takes, takes) })
  }

  forget(id: string): void {
    this.deleted.add(id)
    this.set({ takes: this.state.takes.filter((take) => take.id !== id) })
  }

  private openAll(sealed: RecordingSummary[]): Promise<Take[]> {
    return Promise.all(
      sealed.map(async (one) => {
        const { id, createdAt, durationMs, number } = one
        return { id, createdAt, durationMs, number, opened: await this.open(one).catch(() => null) }
      }),
    )
  }

  private set(change: Partial<TakePagesState>): void {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }
}
