import { SAMPLE_RATE } from "@sooth/protocol"
import { selectTerms, type Provider } from "./session"

const MAX_ENDPOINT_DELAY_MS = 2_000
const ENDPOINT_TOKEN = "<end>"

export const soniox: Provider = {
  label: "Soniox",
  url: "wss://stt-rt.soniox.com/transcribe-websocket",
  // Undocumented; 4 is our assumption.
  maxSpeed: 4,
  protocol({ url, apiKey, model, terms: allTerms }) {
    // The whole context may be about 10000 characters.
    const terms = selectTerms(allTerms, { maxTerms: 300, maxLength: 80, maxTotal: 8000 })
    let settledText = ""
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
      encodeAudio: (audio) => audio,
      handleMessage(raw, events) {
        const message = raw as {
          tokens?: { text: string; is_final: boolean }[]
          finished?: boolean
          error_code?: number
          error_type?: string
        }
        if (message.error_code !== undefined) return events.failed(message.error_type ?? message.error_code)

        const commit = () => {
          const text = settledText.trim()
          settledText = ""
          shownText = ""
          if (text) events.delta(text, true)
        }
        let interimText = ""
        for (const token of message.tokens ?? []) {
          if (token.text === ENDPOINT_TOKEN) commit()
          else if (token.is_final) settledText += token.text
          else interimText += token.text
        }
        if (message.finished) {
          commit()
          events.streamEnded()
          return
        }
        const text = (settledText + interimText).trim()
        if (text === shownText) return
        shownText = text
        events.delta(text, false)
      },
    }
  },
}
