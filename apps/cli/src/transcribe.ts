import { diffWords, fillIn, hasPasteMark, phrasesOf, TakeClient, TakeError, type Api, type DiffPart } from "@sooth/client"
import { explainOwn, type Models } from "@sooth/client/gateway"
import {
  BYTES_PER_MS,
  CLEANUP_MODELS,
  CONTEXT_TERMS_MAX,
  OWN_MODEL,
  TRANSCRIPTION_MODELS,
  type CleanupLevel,
  type StartMessageInput,
  type TakeResult,
} from "@sooth/protocol"
import { joinPieces } from "@sooth/protocol/writing"
import { parseSetting } from "./account"
import { decodeFile, decodeRecording } from "./audio"
import { CliError, command, UsageError } from "./command"
import { findRecording, openAudio, openSealed, withSnippets } from "./recordings"
import { loadSettings, modelsOf, refuseSoothsModels, requireKey, requireSession, unlock } from "./session"
import { bold, clearLive, formatDuration, green, progress, red, showLive } from "./terminal"

/** About a minute, enough for a server to restart. */
const MAX_ATTEMPTS = 15
const CANCEL_WAIT_MS = 3_000
/** Leaves one of the three takes an account can run at once for dictating meanwhile. */
const PARALLEL_RUNS = 2

export const transcribe = command({
  usage: "transcribe FILE [--no-save] [--model ID] [--cleanup ID] [--level full|light|off]",
  summary: "Turn an audio or video file into text. It is saved to your recordings unless you say --no-save.",
  example: "sooth transcribe memo.m4a --level light",
  args: [1, 1],
  options: {
    "no-save": { type: "boolean" },
    model: { type: "string" },
    cleanup: { type: "string" },
    level: { type: "string" },
  },
  async run({ args: [file], values, print }) {
    const chosen = {
      ...(values.model !== undefined && parseSetting("model", values.model)),
      ...(values.cleanup !== undefined && parseSetting("cleanup", values.cleanup)),
      ...(values.level !== undefined && parseSetting("level", values.level)),
    }
    const save = !values["no-save"]
    const session = requireSession()
    const { api } = session
    if (!(await api.me()).publicKey && save) {
      throw new CliError(
        `Saving needs a recovery key. Create it at ${api.server}/app, or use --no-save.`,
        "no_public_key",
      )
    }
    const pcm = await decodeFile(file!)
    const durationMs = Math.round(pcm.length / BYTES_PER_MS)
    const unlocked = await unlock(session)
    if (!unlocked) {
      progress("Without your recovery key this uses Sooth's models, without your words, snippets and settings.")
    }
    const saved = unlocked && (await loadSettings(unlocked))
    if (saved && ("transcriptionModel" in chosen || "cleanupModel" in chosen)) refuseSoothsModels(saved)
    const models = unlocked && saved ? modelsOf(unlocked, saved) : api
    const settings = { ...saved?.get(), ...chosen }
    const snippets = saved?.getSnippets() ?? []
    progress(`Transcribing ${formatDuration(durationMs)} of audio...`)

    const take = await runTake(models, pcm, { settings, phrases: phrasesOf(snippets, false), save }, showLive)
    const { raw, cleanup } = take.result
    const text = fillIn(take.result.text, snippets)
    if (raw) print(text)
    else progress("No speech found.")
    if (cleanup === "failed") progress("Cleanup failed, so some or all of this is the transcript as heard.")
    const problem = await take.saved.then(
      () => null,
      (error: unknown) => explain(error),
    )
    const isSaved = save && raw !== "" && !problem
    if (isSaved) progress(`Saved as ${take.id.slice(5, 13)}.`)
    if (problem) progress(`The text is complete, but the recording wasn't saved: ${problem.message}`)
    return { json: { id: isSaved ? take.id : null, durationMs, text, raw, cleanup }, failed: problem !== null }
  },
})

export const compare = command({
  usage: "compare ID [--models A,B] [--cleanup-models A,B]",
  summary:
    "Run a recording again with other models and show how each text differs from the original.\n" +
    "Nothing is saved. Without options it tries every transcription model.",
  example: "sooth compare 3f9a2c10 --models deepgram/nova-3,soniox/stt-rt-v6",
  args: [1, 1],
  options: { models: { type: "string" }, "cleanup-models": { type: "string" } },
  async run({ args: [id], values, print }) {
    const cleanupModels = splitModels(values["cleanup-models"])?.map((id) => parseSetting("cleanup", id))
    const models = (
      splitModels(values.models) ?? (cleanupModels ? undefined : TRANSCRIPTION_MODELS.map(({ id }) => id))
    )?.map((id) => parseSetting("model", id))

    const session = await requireKey()
    const { api } = session
    const settings = await loadSettings(session)
    refuseSoothsModels(settings)
    const snippets = settings.getSnippets()
    const opened = await openSealed(session, await findRecording(session, id!))
    const phrases = phrasesOf(snippets, hasPasteMark(opened.text))
    const original = withSnippets(opened, snippets)
    const pcm = await decodeRecording(await openAudio(session, original.id))
    const { context } = original
    const current = settings.get()
    // Someone's own models can't run here, so those that they chose here take their place.
    const transcriptionModel =
      original.transcriptionModel === OWN_MODEL.id ? current.transcriptionModel : original.transcriptionModel
    const cleanupModel = original.cleanupModel === OWN_MODEL.id ? current.cleanupModel : original.cleanupModel
    let level: CleanupLevel = original.cleanupLevel
    if (cleanupModels && level === "off") {
      level = "full"
      progress("The original wasn't cleaned up, so this uses level full.")
    }
    const runs = (models ?? [{ transcriptionModel }]).flatMap((model) =>
      (cleanupModels ?? [{ cleanupModel }]).map((cleanup) => ({
        transcriptionModel,
        cleanupModel,
        cleanupLevel: level,
        ...model,
        ...cleanup,
      })),
    )

    // Words removed since then come along as terms.
    const removed = original.words.filter((word) => !current.words.includes(word))
    const terms = [...new Set([...removed, ...context.terms])].slice(0, CONTEXT_TERMS_MAX)
    const options = { context: { ...context, terms }, phrases, save: false }

    const outcomes: ((TakeResult & { diff: DiffPart[] }) | { error: { code: string; message: string } })[] = []
    const label = (run: (typeof runs)[number]) => {
      const name = (list: readonly { id: string; name: string }[], id: string) => list.find((m) => m.id === id)!.name
      const cleanup = level === "off" ? "no cleanup" : `${name(CLEANUP_MODELS, run.cleanupModel)} (${level})`
      return `${name(TRANSCRIPTION_MODELS, run.transcriptionModel)}, ${cleanup}`
    }
    const queue = runs.entries()
    const work = async () => {
      for (const [index, run] of queue) {
        try {
          const { result } = await runTake(api, pcm, { ...options, settings: { ...current, ...run } })
          const text = fillIn(result.text, snippets)
          outcomes[index] = { ...result, text, diff: diffWords(original.text, text) }
        } catch (error) {
          if (!(error instanceof CliError) || error.code === "cancelled") throw error
          outcomes[index] = { error: { code: error.code, message: error.message } }
        }
        progress(`Finished ${label(run)}.`)
      }
    }
    await Promise.all(Array.from({ length: PARALLEL_RUNS }, work))

    print(
      `${bold(`Original: ${original.transcriptionModel}, ${original.cleanupModel} (${original.cleanupLevel})`)}\n${original.text}`,
    )
    runs.forEach((run, index) => {
      const outcome = outcomes[index]!
      print(`\n${bold(label(run))}`)
      if ("error" in outcome) return print(`Failed: ${outcome.error.message}`)
      print(outcome.text || "(no speech found)")
      if (outcome.cleanup === "failed") print("Cleanup failed: this is partly or fully the transcript as heard.")
      const same = outcome.diff.every(({ type }) => type === "same")
      print(same ? "Same words as the original." : `Diff: ${formatDiff(outcome.diff)}`)
    })
    return {
      json: { original, results: runs.map((run, index) => ({ ...run, ...outcomes[index]! })) },
      failed: outcomes.some((outcome) => "error" in outcome),
    }
  },
})

function formatDiff(parts: DiffPart[]): string {
  return parts
    .map(({ type, text }) => {
      if (type === "same") return text
      return type === "removed" ? red(`[-${text}-]`) : green(`{+${text}+}`)
    })
    .join(" ")
}

function splitModels(list: string | undefined): string[] | undefined {
  if (list === undefined) return undefined
  const models = [...new Set(list.split(",").map((id) => id.trim()).filter(Boolean))]
  if (!models.length) throw new UsageError("Give one or more model IDs, separated by commas.")
  return models
}

interface FinishedTake {
  id: string
  result: TakeResult
  /** Settles once the server has saved it. */
  saved: Promise<void>
}

/** Sends recorded audio as a take. Ctrl-C cancels it on the server too. */
async function runTake(
  models: Api | Models,
  pcm: Uint8Array,
  options: Omit<StartMessageInput, "type" | "takeId">,
  live?: (text: string) => void,
): Promise<FinishedTake> {
  const take = new TakeClient(models, options, {
    live: (settled, partial) => live?.(joinPieces([settled, partial])),
    interrupted: (attempt, error) => {
      if (attempt > MAX_ATTEMPTS || error.code === "not_linked") return take.giveUp()
      if (attempt === 1) progress(`${error.message}. Trying again...`)
    },
  })
  let cancelled = false
  const cancel = () => {
    cancelled = true
    progress("Cancelling...")
    take.cancel()
    setTimeout(() => take.giveUp(), CANCEL_WAIT_MS).unref()
  }
  process.once("SIGINT", cancel).once("SIGTERM", cancel)
  void take.done
    .catch(() => {})
    .then(() => process.off("SIGINT", cancel).off("SIGTERM", cancel))
  take.push(pcm)
  take.finish()
  try {
    return { id: take.id, result: await take.result, saved: take.done }
  } catch (error) {
    const unconfirmed = cancelled && error instanceof TakeError && error.code !== "cancelled"
    if (!unconfirmed) throw explain(error)
    throw new CliError(
      "Stopped, but the server couldn't be told. If it had all the audio it may still save it: check `sooth list`.",
      "cancelled",
    )
  } finally {
    clearLive()
  }
}

function explain(error: unknown): Error {
  if (!(error instanceof TakeError)) return error as Error
  const own = explainOwn(error)
  if (own) return new CliError(own, error.code)
  const next: Partial<Record<TakeError["code"], string>> = {
    cancelled: "Nothing was saved.",
    unauthorized: "Run `sooth login`.",
    unreachable: "Check the connection and try again.",
    transcription_unavailable: "Try again later, or choose another model.",
    too_many_takes: "Wait for one to finish and try again.",
    free_hour_used: "It starts over next month.",
    free_budget_used: "It starts over next month.",
  }
  return new CliError([`${error.message.replace(/\.$/, "")}.`, next[error.code]].filter(Boolean).join(" "), error.code)
}
