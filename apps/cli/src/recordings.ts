import { fetchAudio, openRecording, type OpenedRecording } from "@sooth/client"
import type { RecordingSummary } from "@sooth/protocol"
import { pickByPrefix } from "./account"
import { CliError, command, UsageError } from "./command"
import { requireKey, requireSession, type Session, type UnlockedSession } from "./session"
import { formatDuration, formatTime, progress } from "./terminal"

const DEFAULT_LIMIT = 20

export const list = command({
  usage: "list [--limit N]",
  summary: `List your recordings, newest first (${DEFAULT_LIMIT} unless you say otherwise).`,
  example: "sooth list --limit 50",
  options: { limit: { type: "string" } },
  async run({ values, print }) {
    const limit = Number(values.limit ?? DEFAULT_LIMIT)
    if (!Number.isInteger(limit) || limit < 1) throw new UsageError("--limit must be a whole number above 0.")
    const session = await requireKey()
    const recordings: OpenedRecording[] = []
    for await (const sealed of session.api.recordings(Math.min(limit, 200))) {
      recordings.push(await openSealed(session, sealed))
      if (recordings.length === limit) break
    }
    if (!recordings.length) progress("No recordings yet.")
    for (const recording of recordings) print(formatRow(recording, recording.text))
    return { json: { recordings } }
  },
})

export const search = command({
  usage: "search TEXT",
  summary: "Find recordings by what was said. Everything is decrypted and searched on this device.",
  example: 'sooth search "release notes"',
  args: [1, 1],
  async run({ args: [text], print }) {
    const needle = text!.toLowerCase()
    if (!needle.trim()) throw new UsageError("Say what to search for.")
    const session = await requireKey()
    const recordings: OpenedRecording[] = []
    for await (const sealed of session.api.recordings()) {
      const recording = await openSealed(session, sealed)
      const match = [recording.text, recording.raw].find((text) => text.toLowerCase().includes(needle))
      if (match === undefined) continue
      recordings.push(recording)
      const at = match.toLowerCase().indexOf(needle)
      print(formatRow(recording, at > 30 ? `...${match.slice(at - 27)}` : match))
    }
    if (!recordings.length) progress("Nothing found.")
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
    const recording = await openSealed(session, await findRecording(session, id!))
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
  { privateKey, userId }: UnlockedSession,
  sealed: RecordingSummary,
): Promise<OpenedRecording> {
  return openRecording(privateKey, userId, sealed).catch(() => {
    throw new CliError(`Recording ${sealed.id} can't be opened with your recovery key. It may be damaged.`, "cant_open")
  })
}

export async function openAudio({ api, privateKey, userId }: UnlockedSession, id: string): Promise<Uint8Array> {
  return fetchAudio(api, privateKey, userId, id)
}

function formatRow({ id, createdAt, durationMs }: RecordingSummary | OpenedRecording, text: string): string {
  const details = `${id.slice(5, 13)}  ${formatTime(createdAt)}  ${formatDuration(durationMs).padStart(5)}  `
  const room = Math.max((process.stdout.columns || 120) - details.length, 20)
  const line = text.replace(/\s+/g, " ")
  return details + (line.length > room ? `${line.slice(0, room - 3)}...` : line)
}
