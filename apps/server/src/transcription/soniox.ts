import { SAMPLE_RATE } from "@sooth/protocol"
import { selectTerms, type Provider, type SpokenWord } from "./session"

const MAX_ENDPOINT_DELAY_MS = 2_000
const ENDPOINT_TOKEN = "<end>"

/** Often only a part of a word. */
interface Token {
  text: string
  is_final: boolean
  start_ms?: number
  end_ms?: number
  speaker?: string
}

export const soniox: Provider = {
  label: "Soniox",
  url: "wss://stt-rt.soniox.com/transcribe-websocket",
  // Undocumented, so measured: it takes 3.6 seconds at once, and after that 1.1 times real time.
  maxSpeed: 1.1,
  aheadMs: 2_000,
  protocol({ url, apiKey, model, terms: allTerms, tellVoicesApart }) {
    // The whole context may be about 10000 characters.
    const terms = selectTerms(allTerms, { maxTerms: 300, maxLength: 80, maxTotal: 8000 })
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
        ...(terms.length ? { context: { terms } } : {}),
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
          if (text) events.final(text, settled.at(-1)!.end_ms, wordsOf(settled))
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
}

const textOf = (tokens: Token[]) =>
  tokens
    .map(({ text }) => text)
    .join("")
    .trim()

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
