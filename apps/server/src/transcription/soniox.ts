import { SAMPLE_RATE } from "@sooth/protocol"
import { describeError, type Log } from "../log"
import { toWav } from "../pcm"
import { ask } from "./pieces"
import { selectTerms, type PiecesOptions, type Provider, type SpokenWord } from "./session"

const MAX_ENDPOINT_DELAY_MS = 2_000
const ENDPOINT_TOKEN = "<end>"
const POLL_MS = 150
/** For what someone said to get there. It goes on when they cancel, so that it is known what to delete. */
const UPLOAD_WAIT_MS = 10_000
/** What is called this is a piece of Sooth's, and nothing else that the same key was used for. */
const PIECE_NAME = "sooth-piece.wav"
/** No piece takes as long as this. */
const LEFT_AFTER_MS = 5 * 60 * 1000

/** Often only a part of a word. */
interface Token {
  text: string
  is_final: boolean
  start_ms?: number
  end_ms?: number
  speaker?: string
  language?: string
}

/** For both of its models. */
function hints({ terms: all, languages }: Pick<PiecesOptions, "terms" | "languages">) {
  // The whole context may be about 10000 characters.
  const terms = selectTerms(all, { maxTerms: 300, maxLength: 80, maxTotal: 8000 })
  return {
    enable_language_identification: true,
    ...(languages.codes.length && { language_hints: languages.codes, language_hints_strict: languages.only }),
    ...(terms.length && { context: { terms } }),
  }
}

export const soniox: Provider = {
  label: "Soniox",
  url: "wss://stt-rt.soniox.com/transcribe-websocket",
  piecesUrl: "https://api.soniox.com/v1",
  // Undocumented, so measured: it takes 3.6 seconds at once, and after that 1.1 times real time.
  maxSpeed: 1.1,
  aheadMs: 2_000,
  protocol({ url, apiKey, model, terms, languages, tellVoicesApart }) {
    let settled: Token[] = []
    let shownText = ""
    const wordsOf = (tokens: Token[]) => (tellVoicesApart ? spokenWords(tokens) : undefined)
    return {
      url,
      headers: { Authorization: `Bearer ${apiKey}` },
      openingMessage: JSON.stringify({
        model,
        audio_format: "pcm_s16le",
        sample_rate: SAMPLE_RATE,
        num_channels: 1,
        enable_endpoint_detection: true,
        max_endpoint_delay_ms: MAX_ENDPOINT_DELAY_MS,
        ...(tellVoicesApart && { enable_speaker_diarization: true }),
        ...hints({ terms, languages }),
      }),
      flushMessages: [""],
      // Its own estimate: it charges for tokens, and a little for the terms too.
      usdPerHour: 0.12,
      encodeAudio: (audio) => audio,
      handleMessage(raw, events) {
        const message = raw as {
          tokens?: Token[]
          finished?: boolean
          error_code?: number
          error_type?: string
        }
        if (message.error_code !== undefined) return events.failed(message.error_type ?? message.error_code)

        const commit = () => {
          const text = textOf(settled)
          if (text) events.final(text, settled.at(-1)!.end_ms, wordsOf(settled), mostly(settled))
          settled = []
          shownText = ""
        }
        const interim: Token[] = []
        for (const token of message.tokens ?? []) {
          if (token.text === ENDPOINT_TOKEN) commit()
          else if (token.is_final) settled.push(token)
          else interim.push(token)
        }
        if (message.finished) {
          commit()
          events.streamEnded()
          return
        }
        const tokens = [...settled, ...interim]
        const text = textOf(tokens)
        if (text === shownText) return
        shownText = text
        events.partial(text, wordsOf(tokens))
      },
    }
  },
  pieces({ url, apiKey, model, terms, languages, log }) {
    const headers = authorized(apiKey)
    const get = <Answer>(path: string, signal: AbortSignal) => ask<Answer>(`${url}/${path}`, { headers, signal })
    return {
      usdPerHour: 0.1,
      async hear(pcm, signal) {
        const made: string[] = []
        const make = async (kind: string, body: FormData | string) => {
          signal.throwIfAborted()
          const { id } = await ask<{ id: string }>(`${url}/${kind}`, {
            method: "POST",
            headers: { ...headers, ...(typeof body === "string" && { "content-type": "application/json" }) },
            body,
            signal: AbortSignal.timeout(UPLOAD_WAIT_MS),
          })
          made.unshift(`${kind}/${id}`)
          return id
        }
        try {
          const file = new FormData()
          file.set("file", toWav(pcm), PIECE_NAME)
          const fileId = await make("files", file)
          const id = await make(
            "transcriptions",
            JSON.stringify({ model, file_id: fileId, ...hints({ terms, languages }) }),
          )
          for (;;) {
            const { status } = await get<{ status: string }>(`transcriptions/${id}`, signal)
            if (status === "completed") break
            if (status === "error") throw new Error("Soniox couldn't hear it")
            await Bun.sleep(POLL_MS)
          }
          const { tokens } = await get<{ tokens: Token[] }>(`transcriptions/${id}/transcript`, signal)
          const words = tokens.map(({ text, start_ms: start, end_ms: end }) => ({
            text,
            start: start === undefined ? undefined : start / 1_000,
            end: end === undefined ? undefined : end / 1_000,
          }))
          return { words, language: mostly(tokens) }
        } finally {
          for (const path of made) void remove(`${url}/${path}`, apiKey, log)
        }
      },
    }
  },
}

const authorized = (apiKey: string) => ({ Authorization: `Bearer ${apiKey}` })

/** It keeps both the audio and the text for 30 days otherwise. */
async function remove(url: string, apiKey: string, log: Log): Promise<void> {
  try {
    const init = { method: "DELETE", headers: authorized(apiKey), signal: AbortSignal.timeout(UPLOAD_WAIT_MS) }
    const { ok, status } = await fetch(url, init)
    if (!ok && status !== 404) log("soniox_kept_piece", { status })
  } catch (error) {
    log("soniox_kept_piece", describeError(error))
  }
}

/**
 * Deletes what is still there of pieces that are over: it deletes no text while it works on it, as it may when someone
 * cancels, and a server may stop in the middle of a piece.
 */
export async function removeLeftPieces(url: string, apiKey: string, log: Log): Promise<void> {
  try {
    for (const kind of ["transcriptions", "files"] as const) {
      const init = { headers: authorized(apiKey), signal: AbortSignal.timeout(UPLOAD_WAIT_MS) }
      const answer = await ask<Record<typeof kind, { id: string; filename: string; created_at: string }[]>>(
        `${url}/${kind}`,
        init,
      )
      for (const { id, filename, created_at: createdAt } of answer[kind]) {
        if (filename !== PIECE_NAME || Date.parse(createdAt) > Date.now() - LEFT_AFTER_MS) continue
        await remove(`${url}/${kind}/${id}`, apiKey, log)
      }
    }
  } catch (error) {
    log("soniox_pieces_not_listed", describeError(error))
  }
}

const textOf = (tokens: Token[]) =>
  tokens
    .map(({ text }) => text)
    .join("")
    .trim()

/** The language with the most tokens. */
function mostly(tokens: Token[]): string | undefined {
  const counts = new Map<string, number>()
  for (const { language } of tokens) if (language) counts.set(language, (counts.get(language) ?? 0) + 1)
  return [...counts].toSorted(([, a], [, b]) => b - a)[0]?.[0]
}

function spokenWords(tokens: Token[]): SpokenWord[] {
  const spoken: SpokenWord[] = []
  for (const { text, start_ms: startMs, end_ms: endMs, speaker: voice } of tokens) {
    const last = spoken.at(-1)
    if (last && last.voice === voice && !/^\s/.test(text)) {
      last.text += text
      last.endMs = endMs
    } else {
      spoken.push({ text, startMs, endMs, voice })
    }
  }
  return spoken
}
