import { fillIn, hasPasteMark, phrasesOf, TakeClient, TakeError } from "@sooth/client"
import { explainOwn } from "@sooth/client/gateway"
import type { LiveAccount } from "@sooth/client/live-account"
import { findTerms } from "@sooth/client/screen-terms"
import { CONTEXT_SELECTED_MAX, type CleanupOutcome, type TakeContext } from "@sooth/protocol"
import type { Prefs, StoneView, Words } from "../shared"
import type { Screen } from "./helper"
import { joinTo } from "./joining"
import { Learning } from "./learning"
import { log } from "./log"
import type { Talks } from "./press"

/** The take waits this long for what is on the screen before it goes to the server without. */
const CONTEXT_WITHIN_MS = 300
const DONE_MS = 1_000
/** Whoever waits longer than this for a text is told that it comes later. */
const LATE_MS = 10_000

const NOTHING_SAID = "No words in that recording."
const NOTHING_COPIED = "There’s no copied text to paste."
const NO_WORDS: Words = { settled: "", partial: "", tidied: null }

interface Notice {
  text: string
  action?: { label: string; run(): void }
  /** What it is about, and what takes each of them back. */
  learned?: { word: string; undo(): void }[]
}

/** Everything around a take that the system or another part of the app does. */
interface Surroundings {
  show(view: StoneView): void
  /** Records for this take, or no longer. */
  microphone(take: number | null): void
  /** `ask` lets the system ask, which takes the focus away from where someone wanted to write. */
  microphoneAllowed(): boolean | "ask"
  askForMicrophone(): void
  /** Null for someone who can't dictate yet. */
  account(): Promise<LiveAccount> | null
  prefs(): Prefs
  /** Resolves when the shortcut isn't held, whose keys would make something else of pasting. */
  shortcutReleased(): Promise<void>
  read(withTexts: boolean, withinMs: number): Promise<Screen>
  /** False when someone has to allow it first. */
  mayType(): boolean
  paste(text: string): Promise<boolean>
  /** What someone has copied, or nothing when that isn't text. */
  copied(): Promise<string>
  copy(text: string): void
  /** Tells that a text came late, or couldn't be typed, and copies it for whoever wants it. */
  notify(text: string): void
  openWindow(path?: string): void
}

/** One take. It is made before it is known what is on the screen, and keeps what is said until then. */
class Take {
  words = NO_WORDS
  silenced = false
  /** The microphone that they chose, where it isn't connected and they don't know that yet. */
  missing: string | null = null
  trouble: Pick<TakeError, "code" | "gateway"> | null = null
  late = false
  /** What they have closed, and don't have to see again until it is over and comes back. */
  closed: string | null = null
  private client: TakeClient | null = null
  private early: Uint8Array[] = []
  private finished = false
  private readonly end = Promise.withResolvers<null>()
  /** When it is cancelled. */
  readonly cancelled = this.end.promise
  hasAudio = false
  private readonly turn = Promise.withResolvers<void>()
  /** When the next one may be typed. */
  readonly over = this.turn.promise

  constructor(
    readonly number: number,
    /** When the one before is over, as texts are typed in the order they were spoken. */
    readonly before: Promise<void>,
  ) {}

  letNextGo(): void {
    this.turn.resolve()
  }

  connect(client: TakeClient): void {
    this.client = client
    for (const pcm of this.early) client.push(pcm)
    this.early = []
    if (this.finished) client.finish()
  }

  push(pcm: Uint8Array): void {
    this.hasAudio = true
    if (this.client) this.client.push(pcm)
    else this.early.push(pcm)
  }

  finish(): void {
    this.finished = true
    this.client?.finish()
  }

  cancel(): void {
    this.end.resolve(null)
    this.client?.cancel()
  }
}

/** What the stone and the shortcut do: takes, from the first word to the text where the cursor is. */
export class Dictation implements Talks {
  private take: Take | null = null
  /** Those that may still get audio, by their number. */
  private readonly hearing = new Map<number, Take>()
  private readonly waiting = new Set<Take>()
  /** Those that the server doesn't have yet. */
  private readonly unsaved = new Set<Promise<void>>()
  private notice: Notice | null = null
  private noticeTimer: ReturnType<typeof setTimeout> | undefined
  private doneTimer: ReturnType<typeof setTimeout> | undefined
  private takes = 0
  private lastOver = Promise.resolve()
  /** Nobody is there, and what has the cursor may be the field for their password. */
  private locked = false
  private knowsMissing = false
  private readonly learning = new Learning(
    (withinMs) => this.around.read(false, withinMs),
    () => this.around.prefs().readScreen && this.around.prefs().learns,
    (word, undo) => {
      // Together with what is still in view, or nobody could take that back.
      const learned = [...(this.notice?.learned ?? []), { word, undo }]
      const text = `Learned ${learned.map((one) => `“${one.word}”`).join(" and ")}`
      this.tell({ text, action: { label: "Undo", run: () => learned.forEach((one) => one.undo()) }, learned })
    },
  )
  private readonly openSooth = { label: "Open Sooth", run: () => this.around.openWindow() }

  constructor(private readonly around: Surroundings) {}

  get recording(): boolean {
    return this.take !== null
  }

  start = (): boolean => {
    if (this.take || this.locked) return false
    const account = this.around.account()
    if (!account) {
      this.around.openWindow()
      return false
    }
    const allowed = this.around.microphoneAllowed()
    if (allowed === "ask") this.around.askForMicrophone()
    if (!allowed) {
      this.tell({ text: "Sooth isn’t allowed to use the microphone yet.", action: this.openSooth })
    }
    if (allowed !== true) return false
    const take = new Take(++this.takes, this.lastOver)
    this.lastOver = take.over
    this.learning.stop()
    this.take = take
    this.hearing.set(take.number, take)
    this.clearNotice()
    this.clearDone()
    this.around.microphone(take.number)
    this.refresh()
    const saved = this.send(take, account)
    this.unsaved.add(saved)
    void saved.finally(() => {
      this.unsaved.delete(saved)
      take.letNextGo()
    })
    return true
  }

  finish = (): void => {
    if (!this.take) return
    this.wait(this.take)
    this.take = null
    this.around.microphone(null)
    this.refresh()
  }

  cancel = (): void => {
    const { take } = this
    if (!take) return
    this.take = null
    this.hearing.delete(take.number)
    this.around.microphone(null)
    take.cancel()
    this.refresh()
  }

  audio(number: number, pcm: Uint8Array): void {
    this.hearing.get(number)?.push(pcm)
  }

  silenced(number: number, silenced: boolean): void {
    const take = this.hearing.get(number)
    if (take) this.change(take, { silenced })
  }

  /** Once is enough, until it has been there again. */
  missing(number: number, isMissing: boolean): void {
    const take = this.hearing.get(number)
    if (take && isMissing && !this.knowsMissing) this.change(take, { missing: this.around.prefs().microphone })
    this.knowsMissing = isMissing
  }

  /** The microphone has stopped, by itself when there is an error. */
  audioEnded(number: number, error: string | null): void {
    const take = this.hearing.get(number)
    if (!take) return
    this.hearing.delete(number)
    if (this.take === take) this.finish()
    if (error !== null) log("Recording", { code: error })
    if (take.hasAudio) {
      take.finish()
      if (error !== null) this.tell({ text: "The recording stopped early. What you said until then is on its way." })
    } else {
      this.waiting.delete(take)
      take.cancel()
      this.tell({ text: error === null ? NOTHING_SAID : "The microphone didn’t start. Check that one is connected." })
    }
    this.refresh()
  }

  /** With what it still had. */
  microphoneGone(why: string): void {
    for (const number of [...this.hearing.keys()]) this.audioEnded(number, why)
  }

  setLocked(locked: boolean): void {
    this.locked = locked
    if (!locked) return
    this.learning.stop()
    this.finish()
  }

  /** Resolves when the server has everything. */
  async settled(): Promise<void> {
    while (this.unsaved.size) await Promise.allSettled(this.unsaved)
  }

  act = (): void => {
    const { notice } = this
    this.closeNotice()
    notice?.action?.run()
  }

  closeNotice = (): void => {
    this.clearNotice()
    this.refresh()
  }

  closeProblem = (): void => {
    if (this.take) this.take.closed = problemOf(this.take)
    this.refresh()
  }

  /** Until it is read. */
  keepNotice(keep: boolean): void {
    clearTimeout(this.noticeTimer)
    if (keep) return
    this.noticeTimer = undefined
    this.refresh()
  }

  tell(notice: Notice): void {
    this.clearNotice()
    this.notice = notice
    this.refresh()
  }

  /** Until the server has saved it, or it is over in another way. */
  private async send(take: Take, account: Promise<LiveAccount>): Promise<void> {
    const { readScreen, pasteCopied } = this.around.prefs()
    const reading = readScreen ? this.around.read(true, CONTEXT_WITHIN_MS) : null
    // Without the settings the names would be wrong, so an unreachable server holds up the take, but not the recording.
    const slow = setTimeout(() => this.change(take, { trouble: { code: "unreachable", gateway: null } }), 3_000)
    let known: [Screen | null, LiveAccount] | null
    try {
      known = await Promise.race([Promise.all([reading, account]), take.cancelled])
    } catch (error) {
      return this.failed(take, error)
    } finally {
      clearTimeout(slow)
    }
    if (!known) return
    const [screen, live] = known
    const { models, settings } = live
    const context = screen ? contextOf(screen) : undefined
    const snippets = settings.getSnippets()
    const client = new TakeClient(
      models,
      { context, settings: settings.get(), phrases: phrasesOf(snippets, pasteCopied) },
      {
        live: (settled, partial) => this.change(take, { words: { ...take.words, settled, partial }, trouble: null }),
        tidied: (latest) => {
          const tidied = latest && { ...latest, text: fillIn(latest.text, snippets) }
          this.change(take, { words: { ...take.words, tidied } })
        },
        interrupted: (_, trouble) => this.change(take, { trouble }),
        limit: () => this.limit(take),
        spoke: (languages) => void settings.hearLanguages(languages).catch((error) => log("Learning a language", error)),
      },
    )
    take.connect(client)
    try {
      const { text: marked, cleanup } = await client.result
      this.waiting.delete(take)
      if (marked && !take.late) {
        await take.before
        // Someone who goes on right away gets this one before the next.
        await this.around.shortcutReleased()
      }
      const copied = hasPasteMark(marked) ? await this.around.copied() : undefined
      const text = fillIn(marked, snippets, copied)
      if (!marked) this.tell({ text: NOTHING_SAID })
      else if (!text.trim()) this.tell({ text: NOTHING_COPIED })
      else if (take.late || this.locked) this.around.notify(text)
      else {
        const typed = await this.type(text, replaceable(cleanup, context))
        // What was put in for a phrase isn't for the server.
        if (typed && text === marked) void this.learning.follow(text, live)
        if (typed && copied === "") this.tell({ text: `${NOTHING_COPIED} The rest is there.` })
      }
      take.letNextGo()
      this.refresh()
      await client.done
    } catch (error) {
      this.failed(take, error)
    }
  }

  private async type(text: string, mayReplace: (selected: string) => boolean): Promise<boolean> {
    const field = await this.around.read(false, CONTEXT_WITHIN_MS)
    // Whoever dictates doesn't dictate a password: the cursor moved there since.
    if (!field.secure && mayReplace(field.selected) && (await this.around.paste(joinTo(field, text)))) {
      this.clearDone()
      this.doneTimer = setTimeout(() => {
        this.clearDone()
        this.refresh()
      }, DONE_MS)
      return true
    }
    if (this.take) {
      // They wouldn't see it now, and a copy that nobody hears about only replaces what they had copied.
      this.around.notify(text)
    } else {
      this.around.copy(text)
      if (this.around.mayType()) this.tell({ text: "Couldn’t type it here, so it’s copied. It’s also in Sooth." })
      else {
        const action = { label: "Let Sooth type", run: () => this.around.openWindow("/app") }
        this.tell({ text: "Your Mac doesn’t let Sooth type yet, so your text is copied.", action })
      }
    }
    return false
  }

  private failed(take: Take, error: unknown): void {
    this.waiting.delete(take)
    if (error instanceof TakeError && error.code === "cancelled") return this.refresh()
    log("A take", error)
    if (this.take === take) this.cancel()
    this.tell(this.refusal(error))
  }

  private refusal(error: unknown): Notice {
    const openSettings = { label: "Open settings", run: () => this.around.openWindow("/app/settings") }
    const own = explainOwn(error)
    if (own) return { text: own, action: openSettings }
    switch (error instanceof TakeError ? error.code : null) {
      case "free_hour_used":
        return { text: "You’ve used this month’s free hour, so this wasn’t written down." }
      case "free_budget_used":
        return { text: "Sooth has given away all the free time it can this month, so this wasn’t written down." }
      case "transcription_unavailable":
        return {
          text: "The server can’t use the model you chose under Listens. Choose another.",
          action: openSettings,
        }
      case "unauthorized":
      case "no_public_key":
        return { text: "You’re signed out, so this wasn’t written down.", action: this.openSooth }
      default:
        return { text: "Something went wrong with that recording. Try again." }
    }
  }

  private limit(take: Take): void {
    if (this.take !== take) return
    this.finish()
    this.tell({ text: "That was an hour, the longest a recording can be. The text is on its way." })
  }

  private wait(take: Take): void {
    this.waiting.add(take)
    setTimeout(() => {
      if (!this.waiting.delete(take)) return
      take.late = true
      take.letNextGo()
      const { trouble } = take
      const slow = trouble?.code === "unreachable" ? "Can’t reach the server." : "This is taking a while."
      this.tell({ text: `${explainOwn(trouble) ?? slow} Leave Sooth running, and it tells you when the text is ready.` })
    }, LATE_MS)
  }

  private change(take: Take, change: Partial<Pick<Take, "words" | "trouble" | "silenced" | "missing">>): void {
    Object.assign(take, change)
    if (!problemOf(take)) take.closed = null
    if (this.take === take) this.refresh()
  }

  private clearNotice(): void {
    clearTimeout(this.noticeTimer)
    this.noticeTimer = undefined
    this.notice = null
  }

  private clearDone(): void {
    clearTimeout(this.doneTimer)
    this.doneTimer = undefined
  }

  private refresh(): void {
    this.around.show(this.view())
  }

  private view(): StoneView {
    const { take, notice } = this
    if (take) return { kind: "recording", take: take.number, words: take.words, problem: shownProblemOf(take) }
    if (notice) {
      // What he learned shows only once he gets it.
      const ms = Math.max(notice.learned ? 6_000 : 4_000, 70 * notice.text.length)
      this.noticeTimer ??= setTimeout(this.closeNotice, ms)
      return { kind: "notice", text: notice.text, action: notice.action?.label ?? null, learned: !!notice.learned }
    }
    if (this.waiting.size) return { kind: "waiting" }
    return { kind: this.doneTimer ? "done" : "rest" }
  }
}

function shownProblemOf(take: Take): string | null {
  const problem = problemOf(take)
  return problem === take.closed ? null : problem
}

function problemOf({ silenced, trouble, missing }: Take): string | null {
  if (silenced) return "The microphone is off or in use by another app."
  if (!trouble) return missing && `${missing} isn’t connected. Recording with the system’s microphone.`
  const { code, gateway } = trouble
  if (code === "not_linked") return `${gateway} doesn’t know this link any more. Still recording.`
  if (code !== "unreachable") return `${gateway ?? "Sooth"} is having trouble. Still recording.`
  return `${gateway ? `Can’t reach ${gateway}` : "No connection"}. Still recording.`
}

function contextOf({ app, before, after, selected, texts }: Screen): TakeContext {
  return {
    app,
    before,
    after,
    selected: selected.length > CONTEXT_SELECTED_MAX ? "" : selected,
    terms: findTerms([before, selected, after, ...texts]),
  }
}

/**
 * Only a model that saw the selected text can have told an order about it from a text that replaces it: "make this
 * shorter" may not take its place. Whoever doesn't let Sooth read the screen can't give one.
 */
function replaceable(cleanup: CleanupOutcome, context: TakeContext | undefined): (selected: string) => boolean {
  return (selected) =>
    !context ||
    !selected.trim() || cleanup === "off" || (cleanup === "cleaned" && selected === context.selected)
}
