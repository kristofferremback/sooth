import { splitWords } from "@sooth/protocol/writing"
import type { OpenedRecording, RecordingSummary } from "@sooth/protocol"
import type { Api } from "./api"
import type { LiveSettings } from "./live-settings"
import { monthOf } from "./time"

const PAGE_SIZE = 200
/** Usually little or nothing is new, and each recording comes with all of its text. */
const FIRST_PAGE_SIZE = 20
const DAY_MS = 24 * 60 * 60_000

/**
 * How much someone has said, added up by their own devices, because the server can't read it. What was counted stays when
 * the recording is deleted.
 */
export interface WordCount {
  /** The `place` of the last recording that is in it. */
  upTo: number
  countedAt: number
  /** By `monthOf`, where the device was. */
  months: Record<string, number>
}

/** Adds the recordings that are new since the last time. Any device can go on where another one was. */
export class WordCounter {
  private counting: Promise<void> | null = null
  private soon: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly api: Api,
    private readonly settings: LiveSettings,
    private readonly open: (sealed: RecordingSummary) => Promise<OpenedRecording>,
  ) {}

  catchUp = (): Promise<void> => (this.counting ??= this.count().finally(() => (this.counting = null)))

  /**
   * Once a day is enough while nobody looks. Every device hears of a recording at the same moment, so each waits for
   * another while, and all but the first find that it's done.
   */
  keepUp(): void {
    if (this.soon || !this.isDue()) return
    this.soon = setTimeout(
      () => {
        this.soon = undefined
        if (this.isDue()) void this.catchUp().catch(() => {})
      },
      10_000 + Math.random() * 50_000,
    )
  }

  rest(): void {
    clearTimeout(this.soon)
    this.soon = undefined
  }

  private isDue = () => Date.now() - (this.settings.getWordCount()?.countedAt ?? 0) > DAY_MS

  private async count(): Promise<void> {
    const before = this.settings.getWordCount()
    const from = before?.upTo ?? 0
    const takes = await this.after(from)
    if (before && !takes.length) return
    const months = { ...before?.months }
    for (const { month, words } of takes) months[month] = (months[month] ?? 0) + words
    const next = { upTo: takes[0]?.place ?? from, countedAt: Date.now(), months }
    // What another device has counted meanwhile has some of the same recordings.
    await this.settings.saveWordCount((now) => ((now?.upTo ?? 0) === from ? next : now))
  }

  /** The newest first. */
  private async after(place: number) {
    const counted: { place: number; month: string; words: number }[] = []
    let before: string | null = null
    do {
      const page = await this.api.recordingPage(place && !before ? FIRST_PAGE_SIZE : PAGE_SIZE, before)
      const added = page.recordings.filter((take) => take.place > place)
      const words = await Promise.all(added.map((take) => this.wordsIn(take)))
      counted.push(...added.map((take, i) => ({ place: take.place, month: monthOf(take.createdAt), words: words[i]! })))
      before = added.length === page.recordings.length ? page.next : null
    } while (before)
    return counted
  }

  /** One that can't be opened has none, or nothing after it would ever be counted. */
  private async wordsIn(take: RecordingSummary): Promise<number> {
    const opened = await this.open(take).catch(() => null)
    return opened ? countWords(opened.raw) : 0
  }
}

/** A dash by itself isn't one. */
const countWords = (text: string) => splitWords(text).filter((word) => /[\p{L}\p{N}]/u.test(word)).length

const inWords = (n: number) => `${n.toLocaleString("en-GB")} word${n === 1 ? "" : "s"}`

/** Null where none were counted: the recordings may have been deleted before. */
export const wordsIn = ({ months }: WordCount, month: string) => (months[month] ? inWords(months[month]) : null)

/** `count` is null while nothing was ever counted, and the answer while there is nothing to tell. */
export function describeWordCount(count: WordCount | null): string | null {
  if (!count) return "Counting your words…"
  const all = Object.values(count.months).reduce((sum, words) => sum + words, 0)
  if (!all) return null
  const now = count.months[monthOf(Date.now())] ?? 0
  return now === all
    ? `You’ve said ${inWords(all)}.`
    : `You’ve said ${inWords(now)} this month, ${inWords(all)} in all.`
}
