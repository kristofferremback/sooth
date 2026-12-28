import { SAMPLE_RATE } from "@sooth/protocol"
import { selectTerms, type Provider } from "./session"

export const deepgram: Provider = {
  label: "Deepgram",
  url: "wss://api.deepgram.com/v1/listen",
  maxSpeed: 1.2,
  protocol({ url, apiKey, model, terms }) {
    const params = new URLSearchParams({
      encoding: "linear16",
      sample_rate: String(SAMPLE_RATE),
      channels: "1",
      model,
      interim_results: "true",
      endpointing: "300",
      language: "multi",
    })
    // The limit is 500 tokens in total, which 1000 characters stay under.
    for (const term of selectTerms(terms, { maxTerms: 100, maxLength: 1000, maxTotal: 1000 })) {
      params.append("keyterm", term)
    }
    return {
      url: `${url}?${params}`,
      headers: { Authorization: `Token ${apiKey}` },
      flushMessages: [JSON.stringify({ type: "CloseStream" })],
      encodeAudio: (audio) => audio,
      handleMessage(raw, events) {
        const message = raw as {
          type?: string
          is_final?: boolean
          channel?: { alternatives?: { transcript?: string }[] }
        }
        switch (message.type) {
          case "Results": {
            const text = message.channel?.alternatives?.[0]?.transcript ?? ""
            if (text || message.is_final) events.delta(text, message.is_final === true)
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
}
