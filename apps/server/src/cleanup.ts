import type { CleanupLevel, CleanupModel, CleanupOutcome, TakeContext, TidiedText } from "@sooth/protocol"
import { cleanupPrompt, INSTRUCTIONS_REMINDER } from "./cleanup-prompts"
import { describeError, type Log } from "./log"
import type { Timing } from "./timing"

const WINDOW_CHARS = 1_200
/** A window waits this long for a sentence to end, because half a sentence can't be cleaned well. */
const MAX_WINDOW_CHARS = 2_400
const PREVIOUS_TAIL_CHARS = 300
const MAX_TOKENS = 4_096
const TEMPERATURE = 0.2

export interface CleanupService {
  url: string
  apiKey: string
  log: Log
}
export const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"

export interface CleanupInput {
  transcript: string
  /** What was said just before the transcript. */
  previous: string
  words: readonly string[]
  context: TakeContext
}

export interface CleanupOptions {
  model: CleanupModel
  level: Exclude<CleanupLevel, "off">
  /** What the user wants beyond the level, or instead of it. */
  instructions: string
  temperature?: number
}

/** Cleans one piece of transcript with one request. Null when that failed, for whatever reason. */
export async function cleanTranscript(
  { url, apiKey, log }: CleanupService,
  input: CleanupInput,
  { model, level, instructions, temperature = TEMPERATURE }: CleanupOptions,
  timeoutMs: number,
  cancel?: AbortSignal,
): Promise<string | null> {
  const startedAt = performance.now()
  const timeout = AbortSignal.timeout(timeoutMs)
  const report = (outcome: string, fields = {}) => {
    const ms = Math.round(performance.now() - startedAt)
    log("cleanup_attempt", { outcome, model, level, ms, inputLength: input.transcript.length, ...fields })
  }
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: cleanupPrompt(level, instructions) },
          { role: "user", content: userMessage(input) + (instructions && INSTRUCTIONS_REMINDER) },
        ],
        max_tokens: MAX_TOKENS,
        temperature,
        reasoning: { effort: "none" },
        provider: { data_collection: "deny" },
      }),
      signal: cancel ? AbortSignal.any([timeout, cancel]) : timeout,
    })
    if (!res.ok) {
      report("http_error", { status: res.status })
      return null
    }
    const body = (await res.json()) as {
      choices?: { finish_reason?: string; message?: { content?: string | null } }[]
      usage?: { prompt_tokens?: number; completion_tokens?: number }
    }
    const choice = body.choices?.[0]
    const text = choice?.message?.content?.trim() ?? ""
    const complete = choice?.finish_reason === "stop"
    report(!complete ? "incomplete" : text ? "cleaned" : "empty", {
      outputLength: text.length,
      promptTokens: body.usage?.prompt_tokens,
      completionTokens: body.usage?.completion_tokens,
    })
    return complete && text ? text : null
  } catch (error) {
    if (cancel?.aborted) report("canceled")
    else if (timeout.aborted) report("timeout")
    else report("request_failed", describeError(error))
    return null
  }
}

function userMessage({ transcript, previous, words, context }: CleanupInput): string {
  const sections: [string, string][] = [
    ["app", context.app],
    ["spelling_reference", words.join("\n")],
    ["screen_terms", context.terms.join("\n")],
    ["text_before", context.before],
    ["text_after", context.after],
    ["previous_dictation", previous],
    ["transcript", transcript],
  ]
  return sections
    .filter(([, text]) => text.trim())
    .map(([tag, text]) => `<${tag}>\n${text.trim()}\n</${tag}>`)
    .join("\n\n")
}

interface Window {
  raw: string
  attempt: Promise<string | null> | null
  /** What came of the attempt. */
  cleaned: string | null
}

/** Cleans a take while it is being spoken, so that little is left to do when it finishes. */
export class TakeCleanup {
  private readonly windows: Window[] = []
  private readonly abort = new AbortController()
  /** Cancels the open window's speculative request when more is said. */
  private speculation: AbortController | null = null
  private timer: Timer | undefined
  /** Everything up to the last window that was cleaned. */
  tidied: TidiedText | null = null
  onTidied: (tidied: TidiedText) => void = () => {}

  constructor(
    private readonly service: CleanupService,
    /** Null leaves the transcript as heard. */
    private readonly options: CleanupOptions | null,
    private readonly input: Pick<CleanupInput, "words" | "context">,
    private readonly timing: Timing,
  ) {}

  add(final: string): void {
    this.stopSpeculating()
    let window = this.windows.at(-1)
    if (!window || isFull(window)) {
      window = { raw: final, attempt: null, cleaned: null }
      this.windows.push(window)
    } else {
      window.raw += ` ${final}`
      window.attempt = null
      window.cleaned = null
    }
    if (!this.options) return
    if (isFull(window)) {
      window.attempt = this.cleanLive(window, this.abort.signal)
    } else {
      this.timer = setTimeout(() => {
        this.speculation = new AbortController()
        window.attempt = this.cleanLive(window, this.speculation.signal)
      }, this.timing.speculateMs)
    }
  }

  /** Reuses what is already cleaned and gives the rest, and what failed, one last attempt within one deadline. */
  async finish(): Promise<{ text: string; outcome: CleanupOutcome }> {
    clearTimeout(this.timer)
    if (!this.options) return { text: this.windows.map((window) => window.raw).join(" "), outcome: "off" }
    const deadline = performance.now() + this.timing.cleanupFinalMs
    const cleaned = await Promise.all(
      this.windows.map(async (window) => {
        const text = await window.attempt
        if (text) return text
        return this.clean(window, deadline, this.abort.signal)
      }),
    )
    return {
      text: cleaned.map((text, i) => text ?? this.windows[i]!.raw).reduce(joinTexts),
      outcome: cleaned.includes(null) ? "failed" : "cleaned",
    }
  }

  cancel(): void {
    this.stopSpeculating()
    this.abort.abort()
  }

  private stopSpeculating(): void {
    clearTimeout(this.timer)
    this.speculation?.abort()
    this.speculation = null
  }

  /** The signal is aborted as soon as the window has more in it than was cleaned. */
  private async cleanLive(window: Window, signal: AbortSignal): Promise<string | null> {
    const text = await this.clean(window, performance.now() + this.timing.cleanupLiveMs, signal)
    if (!text || signal.aborted) return text
    window.cleaned = text
    const windows = this.windows.slice(0, this.windows.indexOf(window) + 1)
    this.tidied = {
      text: windows.map(({ cleaned, raw }) => cleaned ?? raw).reduce(joinTexts),
      covers: windows.map(({ raw }) => raw).join(" ").length,
    }
    this.onTidied(this.tidied)
    return text
  }

  private async clean(window: Window, deadline: number, signal: AbortSignal): Promise<string | null> {
    const before = this.windows[this.windows.indexOf(window) - 1]
    // As cleaned, so that a list that goes on in this window keeps its format.
    const previous = ((await before?.attempt) ?? before?.raw ?? "").slice(-PREVIOUS_TAIL_CHARS)
    const timeoutMs = Math.max(0, Math.round(deadline - performance.now()))
    const input = { transcript: window.raw, previous, ...this.input }
    return cleanTranscript(this.service, input, this.options!, timeoutMs, signal)
  }
}

function isFull({ raw }: Window): boolean {
  return raw.length > MAX_WINDOW_CHARS || (raw.length > WINDOW_CHARS && /[.!?。！？…]["'”’)]*$/.test(raw))
}

function joinTexts(text: string, next: string): string {
  return text + (/^(- |\d+\. )/.test(next) ? "\n" : " ") + next
}
