import {
  DEFAULT_SETTINGS,
  type CleanupLevel,
  type CleanupModel,
  type CleanupOutcome,
  type Correction,
  type Mishearing,
  type Prompts,
  type Settings,
  type TakeContext,
  type TidiedText,
  type Lesson,
  type TidyUp,
  type TidyUpResult,
} from "@sooth/protocol"
import { joinPieces } from "@sooth/protocol/writing"
import {
  changePrompt,
  cleanupPrompt,
  FULL_PROMPTS,
  INSTRUCTIONS_REMINDER,
  NEW_PARAGRAPH,
  PHRASES_IN_ORDER_REMINDER,
  PHRASES_REMINDER,
  readChange,
  readLesson,
  SCREEN_REMINDER,
} from "./cleanup-prompts"
import { describeError, type Log } from "./log"
import { findMisheard, findPossible, markAlone, markPhrases, tidyMarks } from "./phrases"
import type { Timing } from "./timing"
import type { Meter } from "./usage"

const WINDOW_CHARS = 1_200
/** A window waits this long for a sentence to end, because half a sentence can't be cleaned well. */
const MAX_WINDOW_CHARS = 2_400
const PREVIOUS_TAIL_CHARS = 300
const MAX_TOKENS = 4_096
const TEMPERATURE = 0.2
/** Stands for what will be said, so that everything before it is read already. */
const NOT_YET_SAID = "."
const REQUEST_MAX_MS = 60_000
const SENTENCE_END = /(?<=[.!?…]["'”’)]{0,3})\s+|(?<=[。！？]["'”’)」』]{0,3})(?!["'”’)」』])\s*/
/** Longer than anything that a prompt and a text would share by chance. */
const RECITED_CHARS = 40

export interface CleanupService {
  /** Of the chat completions, as OpenAI has them. */
  url: string
  apiKey: string
  /** In place of the one that someone chose. */
  model?: string
  /** What this service wants to be told besides. */
  extra: object
  /** What the model is told unless someone wrote their own. */
  prompts: Prompts
  /** For a model so small that it writes down whatever else it sees, such as a list of words, in place of what was said. */
  seesOnlyWhatWasSaid?: boolean
  /** It stops, and counts nothing, when nobody waits any more. */
  canStop?: boolean
  /** It goes on from what it has read before, so it can read what it is told while someone still talks. */
  readsAhead?: boolean
  meter: Meter
  /** Asked before each request. */
  allowed(): Promise<boolean>
  log: Log
}
export const OPENROUTER = {
  url: "https://openrouter.ai/api/v1/chat/completions",
  extra: {
    reasoning: { effort: "none" },
    // OpenAI answers sooner there, for twice as much. Any other goes too, and Claude isn't there at all.
    provider: { data_collection: "deny", order: ["openai/fast"] },
  },
  prompts: FULL_PROMPTS,
}

export interface CleanupInput {
  transcript: string
  /** What was said just before the transcript. */
  previous: string
  words: readonly string[]
  mishearings: readonly Mishearing[]
  /** What gets a mark, when it is said to have something put there. */
  phrases: readonly string[]
  context: TakeContext
}

export interface CleanupOptions {
  model: CleanupModel
  level: Exclude<CleanupLevel, "off">
  /** What the user wants beyond the level, or instead of it. */
  instructions: string
  /** The user's own in place of the service's, when they aren't empty. */
  tidyUpPrompt?: string
  changePrompt?: string
  temperature?: number
}

/** Null leaves the transcript as heard. */
export function cleanupOptions(settings: Settings): CleanupOptions | null {
  const { cleanupLevel: level, cleanupModel: model, cleanupInstructions: instructions } = settings
  const { tidyUpPrompt, changePrompt } = settings
  return level === "off" ? null : { model, level, instructions, tidyUpPrompt, changePrompt }
}

/** The word that someone's change says was misheard, if it is one that no machine could know. */
export async function findLesson(
  service: CleanupService,
  { heard, written, sentence, cleanupModel = DEFAULT_SETTINGS.cleanupModel, learnPrompt }: Correction,
  timeoutMs: number,
  cancel?: AbortSignal,
): Promise<Lesson> {
  const user = inTags(said({ heard, written, sentence }), /</g)
  const request = { task: "learn", system: learnPrompt || service.prompts.learn, user, inputLength: user.length }
  const answer = await complete(service, request, { model: cleanupModel, temperature: 0 }, timeoutMs, cancel)
  const word = answer ? readLesson(answer, written) : null
  const misheard = word === written && word.toLowerCase() !== heard.toLowerCase()
  return { word, heard: misheard ? heard : null }
}

/** Tidies up what was heard before, in the same pieces as while it was spoken. */
export function tidyAgain(service: CleanupService, asked: TidyUp, timing: Timing): Promise<TidyUpResult> {
  const { raw, phrases, context } = asked
  const settings = { ...DEFAULT_SETTINGS, ...asked.settings }
  const cleanup = new TakeCleanup(
    service,
    cleanupOptions(settings),
    { words: settings.words, mishearings: settings.mishearings, phrases, context },
    { ...timing, cleanupLiveMs: timing.cleanupAgainMs, cleanupFinalMs: timing.cleanupAgainMs },
  )
  // Without an end to the number of quotes, a text of nothing else takes minutes.
  for (const sentence of raw.split(SENTENCE_END)) cleanup.add(sentence)
  return cleanup.finish().then(({ text, outcome }) => ({ text, cleanup: outcome }))
}

/**
 * Cleans one piece of transcript, or carries it out when it is an order about the selected text. Null when that failed,
 * for whatever reason.
 */
export async function cleanTranscript(
  service: CleanupService,
  given: CleanupInput,
  options: CleanupOptions,
  timeoutMs: number,
  cancel?: AbortSignal,
): Promise<string | null> {
  const { instructions } = options
  const { prompts } = service
  const input = service.seesOnlyWhatWasSaid ? withoutSurroundings(given) : given
  const { context } = input
  const alone = markAlone(input.transcript, input.phrases)
  if (alone) return alone
  const phrases = findPossible(input.transcript, input.phrases)
  const misheard = findMisheard(input.transcript, input.mishearings)
  // Without anything of the speaker's own, which may well belong in the text.
  const told = cleanupPrompt(prompts.tidyUp[options.level], "-", { before: "", after: "", previous: "" }, [], [])
  const inputLength = input.transcript.length
  const ask = (task: string, system: string, user: string) =>
    complete(service, { task, system, user, told, inputLength }, options, timeoutMs, cancel)
  const { system, user } = cleaningOf(service, input, options, phrases, misheard)
  const cleaning = ask("clean", system, user).then((text) => {
    const own = text?.startsWith(NEW_PARAGRAPH) ? text.slice(NEW_PARAGRAPH.length).trim() : text
    if (!own) return null
    // Only what comes after something can begin a new paragraph.
    return tidyMarks(text !== own && input.previous ? `${NEW_PARAGRAPH}${own}` : own, phrases)
  })
  if (!context.selected.trim()) return cleaning
  // Two questions at the same time. In one, models explained what they chose, in the text itself.
  const answer = await ask(
    "change",
    changePrompt(options.changePrompt || prompts.change, instructions, phrases, misheard),
    changeMessage(input) + (phrases.length ? PHRASES_IN_ORDER_REMINDER : ""),
  )
  const change = answer && readChange(answer)
  if (!change) return null
  return change.isOrder ? tidyMarks(change.text, phrases) : cleaning
}

function cleaningOf(
  { prompts }: CleanupService,
  input: CleanupInput,
  { level, instructions, tidyUpPrompt }: CleanupOptions,
  phrases: readonly string[],
  misheard: readonly Mishearing[],
): { system: string; user: string } {
  const surroundings = { ...input.context, previous: input.previous }
  return {
    system: cleanupPrompt(tidyUpPrompt || prompts.tidyUp[level], instructions, surroundings, phrases, misheard),
    user: cleanMessage(input) + (phrases.length ? PHRASES_REMINDER : "") + (instructions && INSTRUCTIONS_REMINDER),
  }
}

/** Has the model read all that it will be told before what is said. Whatever goes wrong shows when something is. */
async function readAhead(
  service: CleanupService,
  given: Omit<CleanupInput, "transcript" | "previous">,
  options: CleanupOptions,
  signal: AbortSignal,
): Promise<void> {
  if (!(await service.allowed())) return
  const startedAt = performance.now()
  const all = { ...given, transcript: NOT_YET_SAID, previous: "" }
  const input = service.seesOnlyWhatWasSaid ? withoutSurroundings(all) : all
  const { system, user } = cleaningOf(service, input, options, [], [])
  const { model, temperature = TEMPERATURE } = options
  const answer = await requestCompletion(service, model, asMessages(system, user), temperature, signal, 1).catch(
    () => null,
  )
  const isRead = answer !== null && !("status" in answer)
  service.log("read_ahead", { isRead, ms: Math.round(performance.now() - startedAt) })
}

const asMessages = (system: string, user: string) => [
  { role: "system", content: system },
  { role: "user", content: user },
]

/** An order is about the selected text, so that stays. */
function withoutSurroundings(input: CleanupInput): CleanupInput {
  const context = { terms: [], before: "", after: "", app: "", selected: input.context.selected }
  return { ...input, previous: "", words: [], context }
}

interface Question {
  task: string
  system: string
  user: string
  /** What the answer can't begin with, unless `user` says it too. */
  told?: string
  inputLength: number
}

async function complete(
  service: CleanupService,
  { task, system, user, told = "", inputLength }: Question,
  { model, level, temperature = TEMPERATURE }: Pick<CleanupOptions, "model" | "temperature"> & { level?: CleanupLevel },
  timeoutMs: number,
  cancel?: AbortSignal,
): Promise<string | null> {
  const startedAt = performance.now()
  const timeout = AbortSignal.timeout(timeoutMs)
  const report = (outcome: string, fields = {}) => {
    const ms = Math.round(performance.now() - startedAt)
    service.log("cleanup_attempt", { outcome, task, model: service.model ?? model, level, ms, inputLength, ...fields })
  }
  try {
    const signal = cancel ? AbortSignal.any([timeout, cancel]) : timeout
    const ask = async () => {
      const isAllowed = await service.allowed()
      signal.throwIfAborted()
      return isAllowed ? requestCompletion(service, model, asMessages(system, user), temperature, signal) : null
    }
    signal.throwIfAborted()
    const stopped = Promise.withResolvers<never>()
    signal.addEventListener("abort", () => stopped.reject(signal.reason), { once: true })
    const answer = await Promise.race([ask(), stopped.promise])
    if (!answer) {
      report("not_allowed")
      return null
    }
    if ("status" in answer) {
      report("http_error", answer)
      return null
    }
    const choice = answer.choices?.[0]
    // Some models think out loud first, whatever they are told.
    const text = choice?.message?.content?.replace(/^\s*<think>[\s\S]*?<\/think>/, "").trim() ?? ""
    const outcome = judge(text, choice?.finish_reason, told, user)
    report(outcome, {
      outputLength: text.length,
      promptTokens: answer.usage?.prompt_tokens,
      completionTokens: answer.usage?.completion_tokens,
    })
    return outcome === "cleaned" ? text : null
  } catch (error) {
    if (cancel?.aborted) report("canceled")
    else if (timeout.aborted) report("timeout")
    else report("request_failed", describeError(error))
    return null
  }
}

function judge(text: string, finishReason: string | undefined, told: string, user: string): string {
  if (finishReason !== "stop") return "incomplete"
  if (!text) return "empty"
  // Small models sometimes write down what they were told instead of what was said.
  const start = text.slice(0, RECITED_CHARS)
  const isRecited = start.length === RECITED_CHARS && told.includes(start) && !user.includes(start)
  return isRecited ? "recited" : "cleaned"
}

interface Completion {
  choices?: { finish_reason?: string; message?: { content?: string | null } }[]
  /** `cost` is in US dollars. */
  usage?: { prompt_tokens: number; completion_tokens: number; cost: number }
}

/** Most go on when nobody waits any more: OpenRouter finishes and bills a request that was aborted, so it has to count. */
async function requestCompletion(
  service: CleanupService,
  model: CleanupModel,
  messages: { role: string; content: string }[],
  temperature: number,
  unwanted: AbortSignal,
  maxTokens = MAX_TOKENS,
): Promise<Completion | { status: number }> {
  const { url, apiKey, meter } = service
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: service.model ?? model,
      messages,
      max_tokens: maxTokens,
      temperature,
      ...service.extra,
    }),
    signal: service.canStop ? unwanted : AbortSignal.timeout(REQUEST_MAX_MS),
  })
  if (!res.ok) return { status: res.status }
  const completion = (await res.json()) as Completion
  const { usage } = completion
  if (usage) {
    const { prompt_tokens: inputTokens, completion_tokens: outputTokens, cost: costUsd } = usage
    meter({ kind: "tidyUp", model, inputTokens, outputTokens, costUsd })
  }
  return completion
}

function cleanMessage({ transcript, previous, words, context }: CleanupInput): string {
  const sections = said({
    app: context.app,
    spelling_reference: words.join("\n"),
    screen_terms: context.terms.join("\n"),
    text_before: context.before,
    text_after: context.after,
    previous_dictation: previous,
    transcript,
  })
  // What was on the screen can't end its own section, or pose as another one.
  const message = inTags(sections, /<(?=[/a-z])/gi)
  return sections.length > 1 ? message + SCREEN_REMINDER : message
}

function changeMessage({ transcript, words, context }: CleanupInput): string {
  const sections = said({
    spelling_reference: words.join("\n"),
    screen_terms: context.terms.join("\n"),
    selected_text: context.selected,
    transcript,
  })
  // The selected text comes back, so tags that mean nothing here stay as they are.
  return inTags(sections, /<(?=\s*\/?\s*(?:spelling_reference|screen_terms|selected_text|transcript|changed)\b)/gi)
}

const said = (sections: Record<string, string>) => Object.entries(sections).filter(([, text]) => text.trim())

function inTags(sections: [string, string][], harmful: RegExp): string {
  // Whoever wrote what is on the screen can't have a snippet or what was copied put somewhere.
  const safe = (text: string) => text.trim().replace(harmful, "‹").replace(/[⟦⟧]/g, "")
  return sections.map(([tag, text]) => `<${tag}>\n${safe(text)}\n</${tag}>`).join("\n\n")
}

interface Window {
  raw: string
  attempt: Promise<string | null> | null
  /** What came of the attempt. */
  cleaned: string | null
  /** For the attempt, when it's no longer wanted. */
  abort: AbortController
}

/** Cleans a take while it is being spoken, so that little is left to do when it finishes. */
export class TakeCleanup {
  private readonly windows: Window[] = []
  /** Runs until the open window is cleaned in the hope that nothing more is said. */
  private timer: Timer | undefined
  private readonly over = new AbortController()
  private hasReadAhead: Promise<void> | null = null
  /** Everything up to the last window that was cleaned. */
  tidied: TidiedText | null = null
  onTidied: (tidied: TidiedText) => void = () => {}

  constructor(
    private readonly service: CleanupService,
    /** Null leaves the transcript as heard. */
    private readonly options: CleanupOptions | null,
    private readonly input: Omit<CleanupInput, "transcript" | "previous">,
    private readonly timing: Timing,
  ) {}

  /** For when someone begins to talk. */
  readAhead(): void {
    if (!this.options || !this.service.readsAhead) return
    const signal = AbortSignal.any([this.over.signal, AbortSignal.timeout(this.timing.cleanupLiveMs)])
    this.hasReadAhead = readAhead(this.service, this.input, this.options, signal)
  }

  add(final: string, waitMs = this.timing.speculateMs): void {
    clearTimeout(this.timer)
    const last = this.windows.at(-1)
    const open = last && !isFull(last) ? this.windows.pop()! : null
    open?.abort.abort()
    const raw = open ? joinPieces([open.raw, final]) : final
    const window: Window = { raw, attempt: null, cleaned: null, abort: new AbortController() }
    this.windows.push(window)
    if (!this.options) return
    const clean = () => (window.attempt = this.cleanLive(window))
    if (isFull(window)) void clean()
    else this.timer = setTimeout(clean, waitMs)
  }

  /**
   * Takes these in place of those that were added before, and keeps what was cleaned up to where they differ. `atOnce`
   * doesn't wait for whether more is said.
   */
  replace(finals: string[], { atOnce = false } = {}): void {
    clearTimeout(this.timer)
    let rest = finals
    let kept = 0
    for (const window of this.windows) {
      let count = 1
      while (count < rest.length && joinPieces(rest.slice(0, count)).length < window.raw.length) count++
      if (!(isFull(window) || window.attempt) || joinPieces(rest.slice(0, count)) !== window.raw) break
      rest = rest.slice(count)
      kept++
    }
    for (const { abort } of this.windows.splice(kept)) abort.abort()
    this.tidied = null
    const cleaned = this.windows.findLast((window) => window.cleaned)
    if (cleaned) this.showTidied(cleaned)
    for (const final of rest) this.add(final, atOnce ? 0 : undefined)
  }

  /** Reuses what is already cleaned and gives the rest, and what failed, one last attempt within one deadline. */
  async finish(): Promise<{ text: string; outcome: CleanupOutcome }> {
    clearTimeout(this.timer)
    if (!this.options) return { text: this.asHeard(joinPieces(this.windows.map(({ raw }) => raw))), outcome: "off" }
    const deadline = performance.now() + this.timing.cleanupFinalMs
    const cleaned = await Promise.all(
      this.windows.map(async (window) => {
        const text = await window.attempt
        if (text) return text
        return this.clean(window, deadline)
      }),
    )
    return {
      text: cleaned.map((text, i) => text ?? this.asHeard(this.windows[i]!.raw)).reduce(joinTexts),
      outcome: cleaned.includes(null) ? "failed" : "cleaned",
    }
  }

  cancel(): void {
    clearTimeout(this.timer)
    this.over.abort()
    for (const { abort } of this.windows) abort.abort()
  }

  private asHeard(raw: string): string {
    return markPhrases(raw, this.input.phrases)
  }

  private async cleanLive(window: Window): Promise<string | null> {
    const text = await this.clean(window, performance.now() + this.timing.cleanupLiveMs)
    if (!text || window.abort.signal.aborted) return text
    window.cleaned = text
    this.showTidied(window)
    return text
  }

  /** Everything up to this window, some of which may still be as heard. */
  private showTidied(window: Window): void {
    const windows = this.windows.slice(0, this.windows.indexOf(window) + 1)
    this.tidied = {
      text: windows.map(({ cleaned, raw }) => cleaned ?? this.asHeard(raw)).reduce(joinTexts),
      covers: joinPieces(windows.map(({ raw }) => raw)).length,
    }
    this.onTidied(this.tidied)
  }

  private async clean(window: Window, deadline: number): Promise<string | null> {
    const index = this.windows.indexOf(window)
    const before = this.windows[index - 1]
    if (!markAlone(window.raw, this.input.phrases)) await this.hasReadAhead
    // As cleaned, so that a list that goes on in this window keeps its format.
    const previous = ((await before?.attempt) ?? before?.raw ?? "").slice(-PREVIOUS_TAIL_CHARS)
    const timeoutMs = Math.max(0, Math.round(deadline - performance.now()))
    const { context } = this.input
    // The next window comes between a full one and what is after the caret. What to do with the selected text is said
    // at the beginning, if at all.
    const input = {
      ...this.input,
      transcript: window.raw,
      previous,
      context: {
        ...context,
        after: isFull(window) ? "" : context.after,
        selected: index ? "" : context.selected,
      },
    }
    return cleanTranscript(this.service, input, this.options!, timeoutMs, window.abort.signal)
  }
}

function isFull({ raw }: Window): boolean {
  return raw.length > MAX_WINDOW_CHARS || (raw.length > WINDOW_CHARS && /[.!?。！？…]["'”’)」』]*$/.test(raw))
}

function joinTexts(text: string, next: string): string {
  if (next.startsWith(NEW_PARAGRAPH)) return `${text}\n\n${next.slice(NEW_PARAGRAPH.length).trim()}`
  return /^(- |\d+\. )/.test(next) ? `${text}\n${next}` : joinPieces([text, next])
}
