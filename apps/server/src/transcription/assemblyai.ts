import { BYTES_PER_MS, SAMPLE_RATE } from "@sooth/protocol"
import { toWav } from "../pcm"
import { ask, withSpaces } from "./pieces"
import { restrictTo, selectTerms, type Provider } from "./session"

/** It refuses a longer list. */
const MAX_LANGUAGES = 10

/**
 * When it has to choose between languages, it translates: English into Swedish for someone who speaks both. By itself it
 * hears the language right, except in a word or two.
 */
const SHORT_BYTES = 3_000 * BYTES_PER_MS

/** Frames must be 20 to 1000 ms, which the feed's fixed 100 ms chunks satisfy. */
export const assemblyai: Provider = {
  label: "AssemblyAI",
  // It may train on what it hears elsewhere, but not in Europe.
  url: "wss://streaming.eu.assemblyai.com/v3/ws",
  piecesUrl: "https://sync.eu.assemblyai.com/v1/transcribe",
  maxSpeed: 1.25,
  protocol({ url, apiKey, model, terms, languages }) {
    const params = new URLSearchParams({
      sample_rate: String(SAMPLE_RATE),
      encoding: "pcm_s16le",
      speech_model: model,
      language_detection: "true",
    })
    const codes = restrictTo(languages)
    if (codes.length && codes.length <= MAX_LANGUAGES) params.set("language_codes", JSON.stringify(codes))
    const keyterms = selectTerms(terms, { maxTerms: 100, maxLength: 50, maxTotal: Infinity })
    if (keyterms.length) params.set("keyterms_prompt", JSON.stringify(keyterms))
    return {
      url: `${url}?${params}`,
      headers: { Authorization: apiKey },
      flushMessages: [JSON.stringify({ type: "Terminate" })],
      usdPerHour: 0.3,
      encodeAudio: (audio) => audio,
      handleMessage(raw, events) {
        const message = raw as {
          type?: string
          transcript?: string
          end_of_turn?: boolean
          language_code?: string
          words?: { end: number }[]
          error_code?: number
        }
        switch (message.type) {
          case "Turn":
            if (!message.transcript) return
            if (!message.end_of_turn) return events.partial(message.transcript)
            events.final(message.transcript, message.words?.at(-1)?.end, undefined, message.language_code)
            return
          case "Termination":
            events.streamEnded()
            return
          case "Error":
            events.failed(message.error_code ?? "error")
        }
      },
    }
  },
  pieces({ url, apiKey, model, terms, languages }) {
    const codes = restrictTo(languages)
    const keyterms = selectTerms(terms, { maxTerms: 100, maxLength: 50, maxTotal: Infinity })
    const configFor = (pcm: Uint8Array) =>
      JSON.stringify({
        timestamps: true,
        ...(codes.length && (codes.length === 1 || pcm.length < SHORT_BYTES) && { language_codes: codes }),
        ...(keyterms.length && { keyterms_prompt: keyterms }),
      })
    return {
      usdPerHour: 0.3,
      async hear(pcm, signal) {
        const body = new FormData()
        body.set("config", new Blob([configFor(pcm)], { type: "application/json" }))
        body.set("audio", toWav(pcm), "said.wav")
        // It doesn't say in which language that is. The times are in milliseconds, and some words have none.
        const { text, words } = await ask<{ text: string; words: { text: string; start?: number; end?: number }[] }>(
          url,
          { method: "POST", headers: { Authorization: apiKey, "X-AAI-Model": model }, body, signal },
        )
        const timed = words.map(({ text, start, end }) => ({ text, start: inSeconds(start), end: inSeconds(end) }))
        return { words: withSpaces(text, timed) }
      },
    }
  },
}

const inSeconds = (ms?: number | null) => (typeof ms === "number" ? ms / 1_000 : undefined)
