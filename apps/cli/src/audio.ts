import { existsSync } from "node:fs"
import { BYTES_PER_MS, MAX_TAKE_MS, SAMPLE_RATE } from "@sooth/protocol"
import { CliError } from "./command"

export async function decodeFile(path: string): Promise<Uint8Array> {
  if (!existsSync(path)) throw new CliError(`There is no file ${path}.`, "not_found")
  const pcm = await decode(`file:${path}`)
  if (!pcm?.length) throw new CliError(`${path} has no audio that ffmpeg can read.`, "bad_audio")
  if (pcm.length > MAX_TAKE_MS * BYTES_PER_MS) {
    throw new CliError(`${path} is longer than an hour. Split it into shorter files first.`, "too_long")
  }
  return pcm
}

export async function decodeRecording(opus: Uint8Array): Promise<Uint8Array> {
  const pcm = await decode("pipe:0", opus)
  if (!pcm) throw new CliError("ffmpeg couldn't read the recording's audio. It needs Opus support.", "bad_audio")
  return pcm
}

/** Null when ffmpeg can't read it. Stops just past the longest take. */
async function decode(input: string, bytes?: Uint8Array): Promise<Uint8Array | null> {
  const output = ["-vn", "-t", String(MAX_TAKE_MS / 1000 + 1), "-f", "s16le", "-ar", String(SAMPLE_RATE), "-ac", "1"]
  const command = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", input, ...output, "pipe:1"]
  if (!Bun.which("ffmpeg")) throw new CliError("This needs ffmpeg. Install it, for example with your package manager.")
  const ffmpeg = Bun.spawn(command, { stdin: bytes ?? "ignore", stdout: "pipe", stderr: "ignore" })
  // Not bytes(): over 64 KB it gives an ArrayBuffer (Bun 1.3.14).
  const pcm = new Uint8Array(await new Response(ffmpeg.stdout).arrayBuffer())
  return (await ffmpeg.exited) === 0 ? pcm : null
}
