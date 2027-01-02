import { SAMPLE_RATE } from "@sooth/protocol"
import { toWav } from "../pcm"
import { ask, withSpaces } from "./pieces"
import { selectTerms, type PiecesOptions, type Provider } from "./session"

/** For both of its models. */
function paramsFor({ model, terms, languages }: Pick<PiecesOptions, "model" | "terms" | "languages">) {
  // Otherwise it may keep the audio and train on it.
  const params = new URLSearchParams({ model, language: "multi", punctuate: "true", mip_opt_out: "true" })
  // The limit is 500 tokens in total, which 1000 characters stay under.
  const keyterms = selectTerms(terms, { maxTerms: 100, maxLength: 1000, maxTotal: 1000 })
  for (const term of keyterms) params.append("keyterm", term)
  for (const code of languages.codes) params.append("language_hint", code === "yue" ? "zh-HK" : code)
  return { params, hasTerms: keyterms.length > 0 }
}

export const deepgram: Provider = {
  label: "Deepgram",
  url: "wss://api.deepgram.com/v1/listen",
  piecesUrl: "https://api.deepgram.com/v1/listen",
  maxSpeed: 1.2,
  protocol({ url, apiKey, model, terms, languages }) {
    const { params, hasTerms } = paramsFor({ model, terms, languages })
    params.set("encoding", "linear16")
    params.set("sample_rate", String(SAMPLE_RATE))
    params.set("channels", "1")
    params.set("interim_results", "true")
    params.set("endpointing", "300")
    return {
      url: `${url}?${params}`,
      headers: { Authorization: `Token ${apiKey}` },
      flushMessages: [JSON.stringify({ type: "CloseStream" })],
      usdPerHour: hasTerms ? 0.426 : 0.348,
      encodeAudio: (audio) => audio,
      handleMessage(raw, events) {
        const message = raw as {
          type?: string
          is_final?: boolean
          /** Both in seconds. */
          start?: number
          duration?: number
          channel?: { alternatives?: { transcript?: string; languages?: string[] }[] }
        }
        switch (message.type) {
          case "Results": {
            // The one with the most words comes first.
            const { transcript: text = "", languages: [language] = [] } = message.channel?.alternatives?.[0] ?? {}
            const { start, duration } = message
            const endMs = start === undefined || duration === undefined ? undefined : (start + duration) * 1000
            if (message.is_final) events.final(text, endMs, undefined, language)
            else if (text) events.partial(text)
            return
          }
          case "Metadata":
            events.streamEnded()
            return
          case "Error":
            events.failed("error")
        }
      },
    }
  },
  pieces({ url, apiKey, ...options }) {
    const { params, hasTerms } = paramsFor(options)
    return {
      usdPerHour: hasTerms ? 0.39 : 0.312,
      async hear(pcm, signal) {
        const { results } = await ask<Answer>(`${url}?${params}`, {
          method: "POST",
          headers: { Authorization: `Token ${apiKey}`, "content-type": "audio/wav" },
          body: toWav(pcm),
          signal,
        })
        const { transcript = "", words = [], languages: [language] = [] } = results.channels[0]?.alternatives[0] ?? {}
        const spelled = words.map(({ punctuated_word: text, start, end }) => ({ text, start, end }))
        return { words: withSpaces(transcript, spelled), language }
      },
    }
  },
}

interface Answer {
  results: {
    channels: {
      alternatives: {
        transcript: string
        /** The one with the most words comes first. */
        languages?: string[]
        words: { punctuated_word: string; start: number; end: number }[]
      }[]
    }[]
  }
}
