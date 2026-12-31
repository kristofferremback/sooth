import { SAMPLE_RATE } from "@sooth/protocol"
import { selectTerms, type Provider } from "./session"

const MAX_ENDPOINT_DELAY_MS = 2_000
const ENDPOINT_TOKEN = "<end>"

export const soniox: Provider = {
  label: "Soniox",
  url: "wss://stt-rt.soniox.com/transcribe-websocket",
  // Undocumented, so measured: it takes 3.6 seconds at once, and after that 1.1 times real time.
  maxSpeed: 1.1,
  aheadMs: 2_000,
  protocol({ url, apiKey, model, terms: allTerms }) {
    // The whole context may be about 10000 characters.
    const terms = selectTerms(allTerms, { maxTerms: 300, maxLength: 80, maxTotal: 8000 })
    let settledText = ""
    let settledMs: number | undefined
    let shownText = ""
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
        ...(terms.length ? { context: { terms } } : {}),
      }),
      flushMessages: [""],
      // Its own estimate: it charges for tokens, and a little for the terms too.
      usdPerHour: 0.12,
      encodeAudio: (audio) => audio,
      handleMessage(raw, events) {
        const message = raw as {
          tokens?: { text: string; is_final: boolean; end_ms?: number }[]
          finished?: boolean
          error_code?: number
          error_type?: string
        }
        if (message.error_code !== undefined) return events.failed(message.error_type ?? message.error_code)

        const commit = () => {
          const text = settledText.trim()
          settledText = ""
          shownText = ""
          if (text) events.final(text, settledMs)
        }
        let interimText = ""
        for (const token of message.tokens ?? []) {
          if (token.text === ENDPOINT_TOKEN) commit()
          else if (token.is_final) {
            settledText += token.text
            settledMs = token.end_ms
          } else interimText += token.text
        }
        if (message.finished) {
          commit()
          events.streamEnded()
          return
        }
        const text = (settledText + interimText).trim()
        if (text === shownText) return
        shownText = text
        events.partial(text)
      },
    }
  },
}
