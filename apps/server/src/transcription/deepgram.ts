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
      punctuate: "true",
      // Otherwise it may keep the audio and train on it.
      mip_opt_out: "true",
    })
    // The limit is 500 tokens in total, which 1000 characters stay under.
    const keyterms = selectTerms(terms, { maxTerms: 100, maxLength: 1000, maxTotal: 1000 })
    for (const term of keyterms) params.append("keyterm", term)
    return {
      url: `${url}?${params}`,
      headers: { Authorization: `Token ${apiKey}` },
      flushMessages: [JSON.stringify({ type: "CloseStream" })],
      usdPerHour: keyterms.length ? 0.426 : 0.348,
      encodeAudio: (audio) => audio,
      handleMessage(raw, events) {
        const message = raw as {
          type?: string
          is_final?: boolean
          /** Both in seconds. */
          start?: number
          duration?: number
          channel?: { alternatives?: { transcript?: string }[] }
        }
        switch (message.type) {
          case "Results": {
            const text = message.channel?.alternatives?.[0]?.transcript ?? ""
            const { start, duration } = message
            const endMs = start === undefined || duration === undefined ? undefined : (start + duration) * 1000
            if (message.is_final) events.final(text, endMs)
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
}
