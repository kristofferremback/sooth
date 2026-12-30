import { fetchAudio, fillIn, findInRecording, openRecording } from "@sooth/client"
import type { OpenedRecording, RecordingSummary, Snippet } from "@sooth/protocol"
import { pickByPrefix } from "./account"
import { CliError, command, UsageError } from "./command"
import { loadSettings, requireKey, requireSession, type Session, type UnlockedSession } from "./session"
import { formatDuration, formatTime, progress } from "./terminal"

const DEFAULT_LIMIT = 20

/** What `list` and `search` give for a recording that can't be opened. */
type Unopened = Omit<RecordingSummary, "payload"> & { error: { code: string; message: string } }

export const list = command({
  usage: "list [--limit N]",
  summary: `List your recordings, newest first (${DEFAULT_LIMIT} unless you say otherwise).`,
  example: "sooth list --limit 50",
  options: { limit: { type: "string" } },
  async run({ values, print }) {
    const limit = Number(values.limit ?? DEFAULT_LIMIT)
    if (!Number.isInteger(limit) || limit < 1) throw new UsageError("--limit must be a whole number above 0.")
    const session = await requireKey()
    const snippets = (await loadSettings(session)).getSnippets()
    const recordings: (OpenedRecording | Unopened)[] = []
    for await (const sealed of session.api.recordings(Math.min(limit, 200))) {
      recordings.push(await openIfPossible(session, sealed, snippets))
      if (recordings.length === limit) break
    }
    if (!recordings.length) progress("No recordings yet.")
    for (const recording of recordings) print(formatRow(recording))
    return { json: { recordings } }
  },
})

export const search = command({
  usage: "search TEXT",
  summary: "Find recordings by what was said. Everything is decrypted and searched on this device.",
  example: 'sooth search "release notes"',
  args: [1, 1],
  async run({ args: [text], print }) {
    if (!text!.trim()) throw new UsageError("Say what to search for.")
    const session = await requireKey()
    const snippets = (await loadSettings(session)).getSnippets()
    const recordings: (OpenedRecording | Unopened)[] = []
    for await (const sealed of session.api.recordings()) {
      const recording = await openIfPossible(session, sealed, snippets)
      if ("error" in recording) {
        recordings.push(recording)
        print(formatRow(recording))
        continue
      }
      const match = findInRecording(recording, text!)
      if (!match) continue
      recordings.push(recording)
      print(formatRow(recording, match.at > 30 ? `...${match.text.slice(match.at - 27)}` : match.text))
    }
    if (recordings.every((recording) => "error" in recording)) progress("Nothing found.")
    return { json: { recordings } }
  },
})

export const show = command({
  usage: "show ID [--raw]",
  summary: "Print a recording's text, or with --raw the transcript before cleanup.",
  example: "sooth show 3f9a2c10",
  args: [1, 1],
  options: { raw: { type: "boolean" } },
  async run({ args: [id], values, print }) {
    const session = await requireKey()
    const sealed = await findRecording(session, id!)
    const recording = withSnippets(await openSealed(session, sealed), (await loadSettings(session)).getSnippets())
    print(values.raw ? recording.raw : recording.text)
    return { json: recording }
  },
})

export const audio = command({
  usage: "audio ID [-o FILE]",
  summary: "Save a recording's audio as an Ogg Opus file.",
  example: "sooth audio 3f9a2c10 -o memo.ogg",
  args: [1, 1],
  options: { output: { type: "string", short: "o" } },
  async run({ args: [id], values, print }) {
    const session = await requireKey()
    const recording = await findRecording(session, id!)
    const file = values.output ?? `${recording.id}.ogg`
    const opus = await openAudio(session, recording.id)
    try {
      await Bun.write(file, opus)
    } catch {
      throw new CliError(`Couldn't write ${file}. Choose another place with -o FILE.`)
    }
    print(file)
    return { json: { id: recording.id, file, bytes: opus.length } }
  },
})

export const remove = command({
  usage: "delete ID",
  summary: "Delete a recording and its audio for good.",
  example: "sooth delete 3f9a2c10",
  args: [1, 1],
  async run({ args: [id], print }) {
    const session = requireSession()
    const recording = await findRecording(session, id!)
    await session.api.deleteRecording(recording.id)
    print(`Deleted ${recording.id}.`)
    return { json: { deleted: recording.id } }
  },
})

export async function findRecording({ api }: Session, id: string): Promise<RecordingSummary> {
  return pickByPrefix(await Array.fromAsync(api.recordings()), id, "take_", "recording", "sooth list")
}

export async function openSealed(
  { identity, userId }: UnlockedSession,
  sealed: RecordingSummary,
): Promise<OpenedRecording> {
  return openRecording(identity.privateKey, userId, sealed).catch(() => {
    throw new CliError(`Recording ${sealed.id} can't be opened with your recovery key. It may be damaged.`, "cant_open")
  })
}

export const withSnippets = (recording: OpenedRecording, snippets: Snippet[]): OpenedRecording => ({
  ...recording,
  text: fillIn(recording.text, snippets),
})

/** One damaged recording must not hide the others. */
async function openIfPossible(
  session: UnlockedSession,
  sealed: RecordingSummary,
  snippets: Snippet[],
): Promise<OpenedRecording | Unopened> {
  try {
    return withSnippets(await openSealed(session, sealed), snippets)
  } catch (error) {
    if (!(error instanceof CliError)) throw error
    const { payload: _, ...summary } = sealed
    return { ...summary, error: { code: error.code, message: error.message } }
  }
}

export async function openAudio({ api, identity, userId }: UnlockedSession, id: string): Promise<Uint8Array> {
  return fetchAudio(api, identity.privateKey, userId, id)
}

function formatRow(recording: OpenedRecording | Unopened, found?: string): string {
  const { id, createdAt, durationMs } = recording
  const unopened = "Can't be opened with your recovery key. It may be damaged."
  const text = found ?? ("error" in recording ? unopened : recording.text)
  const details = `${id.slice(5, 13)}  ${formatTime(createdAt)}  ${formatDuration(durationMs).padStart(5)}  `
  const room = Math.max((process.stdout.columns || 120) - details.length, 20)
  const line = text.replace(/\s+/g, " ")
  return details + (line.length > room ? `${line.slice(0, room - 3)}...` : line)
}
