import { BYTES_PER_MS, DEFAULT_SETTINGS } from "@sooth/protocol"
import { tidyAgain } from "@sooth/server/cleanup"
import { DEFAULT_TIMING } from "@sooth/server/timing"
import type { GatewayConfig } from "./config"
import { textService } from "./server"
import { transcribe, type Speech } from "./speech"

const LIST_MS = 5_000
/** A model may have to be loaded first. */
const FIRST_ANSWER_MS = 120_000
const TIDY_UP_MS = 20_000
/** Slower than this with the long prompts, and the short ones are worth what they lose. */
const SLOW_MS = 6_000

/** Whatever makes a model answer at once. Which of these a server takes, and which it only ignores, differs. */
const NO_THINKING = [
  { reasoning_effort: "none", chat_template_kwargs: { enable_thinking: false } },
  { chat_template_kwargs: { enable_thinking: false } },
  { reasoning_effort: "none" },
  {},
]
const SAID = "so um lets meet on thursday no wait friday and uh bring the the blue folder"

/** Null when the server doesn't say, and then someone has to know the name. */
export async function listModels({ url, apiKey }: Pick<Speech, "url" | "apiKey">): Promise<string[] | null> {
  const headers = { authorization: `Bearer ${apiKey}` }
  const signal = AbortSignal.timeout(LIST_MS)
  try {
    const res = await fetch(`${url}/models`, { headers, signal })
    const { data } = (await res.json()) as { data: { id: string }[] }
    return data.map(({ id }) => id)
  } catch {
    return null
  }
}

/** How long it takes to hear a second. Rejects when it can't. */
export async function checkSpeech(speech: Speech): Promise<number> {
  const startedAt = performance.now()
  await transcribe(speech, new Uint8Array(1_000 * BYTES_PER_MS), [], new AbortController().signal)
  return Math.round(performance.now() - startedAt)
}

/** Finds out how to ask this model. Rejects when it doesn't answer at all. */
export async function tuneText(model: Speech): Promise<GatewayConfig["text"]> {
  let accepted: object | null = null
  let refusal = ""
  for (const extra of NO_THINKING) {
    const answer = await askShortly(model, extra)
    if (answer.refusal !== undefined) {
      refusal = answer.refusal
      continue
    }
    accepted ??= extra
    if (!answer.text) continue
    accepted = extra
    break
  }
  if (!accepted) throw new Error(`The text model answered ${refusal}`)
  const text = { ...model, extra: accepted as Record<string, unknown>, prompts: "full" as const }
  const { ms, isRight } = await checkText(text)
  return { ...text, prompts: isRight && ms < SLOW_MS ? "full" : "brief" }
}

/** Has it tidy up a sentence, as it will for real. */
export async function checkText(
  text: GatewayConfig["text"],
): Promise<{ ms: number; isRight: boolean; said: string; wrote: string }> {
  const startedAt = performance.now()
  const asked = { raw: SAID, phrases: [], context: { terms: [], before: "", after: "", selected: "", app: "" } }
  const timing = { ...DEFAULT_TIMING, cleanupAgainMs: TIDY_UP_MS }
  const service = textService({ text }, () => {})
  const { text: wrote, cleanup } = await tidyAgain(service, { ...asked, settings: DEFAULT_SETTINGS }, timing)
  const isRight =
    cleanup === "cleaned" && /friday/i.test(wrote) && !/thursday/i.test(wrote) && wrote.length < SAID.length * 1.5
  return { ms: Math.round(performance.now() - startedAt), isRight, said: SAID, wrote }
}

async function askShortly({ url, model, apiKey }: Speech, extra: object): Promise<{ refusal?: string; text?: string }> {
  const messages = [{ role: "user", content: "Answer with only the word yes." }]
  const res = await fetch(`${url}/chat/completions`, {
    method: "POST",
    // Some servers hang up after a refusal, and the next try mustn't go to the connection that is closing.
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json", connection: "close" },
    body: JSON.stringify({ model, messages, max_tokens: 40, ...extra }),
    signal: AbortSignal.timeout(FIRST_ANSWER_MS),
  })
  if (!res.ok) return { refusal: `${res.status}: ${(await res.text()).slice(0, 300)}` }
  const { choices } = (await res.json()) as { choices?: { message?: { content?: string | null } }[] }
  // One that thinks anyway runs out of room before it says anything.
  return { text: choices?.[0]?.message?.content?.replace(/<think>[\s\S]*?(<\/think>|$)/, "").trim() }
}
