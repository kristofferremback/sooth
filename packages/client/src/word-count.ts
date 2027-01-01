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
  /** How long it took to say them, for those whose recording was there to tell. Missing where nobody has looked yet. */
  timed?: Record<string, Timed>
}

interface Timed {
  words: number
  ms: number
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
    const takes = await this.after(before?.timed ? from : 0)
    if (before?.timed && !takes.length) return
    const months = { ...before?.months }
    const timed = { ...before?.timed }
    for (const { place, month, words, ms } of takes) {
      if (place > from) months[month] = (months[month] ?? 0) + words
      const so = timed[month] ?? { words: 0, ms: 0 }
      if (words) timed[month] = { words: so.words + words, ms: so.ms + ms }
    }
    const next = { upTo: Math.max(from, takes[0]?.place ?? 0), countedAt: Date.now(), months, timed }
    // What another device has counted meanwhile has some of the same recordings.
    await this.settings.saveWordCount((now) => ((now?.upTo ?? 0) === from ? next : now))
  }

  /** The newest first. */
  private async after(place: number) {
    const counted: { place: number; month: string; words: number; ms: number }[] = []
    let before: string | null = null
    do {
      const page = await this.api.recordingPage(place && !before ? FIRST_PAGE_SIZE : PAGE_SIZE, before)
      const added = page.recordings.filter((take) => take.place > place)
      const words = await Promise.all(added.map((take) => this.wordsIn(take)))
      counted.push(
        ...added.map(({ place, createdAt, durationMs: ms }, i) => ({
          place,
          month: monthOf(createdAt),
          words: words[i]!,
          ms,
        })),
      )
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

/** `count` is null while nothing was ever counted. There is always something to tell, so that nothing has to move for it. */
export function describeWordCount(count: WordCount | null, failed: boolean): string {
  if (!count) return failed ? "Your words couldn’t be counted." : "Counting your words…"
  const all = sum(Object.values(count.months))
  if (!all) return "You haven’t said anything yet."
  const now = count.months[monthOf(Date.now())] ?? 0
  const said =
    now === all ? `You’ve said ${inWords(all)}.` : `You’ve said ${inWords(now)} this month, ${inWords(all)} in all.`
  const saved = describeSaved(Object.values(count.timed ?? {}))
  return saved ? `${said} Not typing them saved you ${saved}.` : said
}

/** What people type in a minute on average, on a phone and on a computer, as studies of 37,000 and 168,000 found. */
export const TYPED_A_MINUTE = { phone: 36, computer: 52 }

/** How much longer it takes to type those of a month, or null when that isn't worth telling. */
export const savedIn = ({ timed }: WordCount, month: string) => describeSaved(timed?.[month] ? [timed[month]] : [])

function describeSaved(timed: Timed[]): string | null {
  const [words, ms] = [sum(timed.map(({ words }) => words)), sum(timed.map(({ ms }) => ms))]
  const least = words / TYPED_A_MINUTE.computer - ms / 60_000
  const most = words / TYPED_A_MINUTE.phone - ms / 60_000
  const [from, to] = [roughly(least), roughly(most)]
  if (!to) return null
  const inFull = ({ amount, unit }: Rough) => `${amount} ${unit}${amount === "1" ? "" : "s"}`
  if (!from) return `up to ${inFull(to)}`
  if (from.unit !== to.unit) return `${inFull(from)} to ${inFull(to)}`
  return from.amount === to.amount ? `about ${inFull(to)}` : `${from.amount} to ${inFull(to)}`
}

interface Rough {
  amount: string
  unit: "minute" | "hour"
}

/** Null for less than a minute. */
function roughly(minutes: number): Rough | null {
  if (minutes < 1) return null
  if (minutes < 59.5) return { amount: `${Math.round(minutes)}`, unit: "minute" }
  const halves = Math.round(minutes / 30)
  const hours = Math.floor(halves / 2)
  const isHalf = hours < 10 && halves % 2
  return { amount: isHalf ? `${hours}½` : hours.toLocaleString("en-GB"), unit: "hour" }
}

const sum = (numbers: number[]) => numbers.reduce((total, n) => total + n, 0)
