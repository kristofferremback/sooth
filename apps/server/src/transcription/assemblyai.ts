import { SAMPLE_RATE } from "@sooth/protocol"
import { selectTerms, type Provider } from "./session"

/** Frames must be 20 to 1000 ms, which the feed's fixed 100 ms chunks satisfy. */
export const assemblyai: Provider = {
  label: "AssemblyAI",
  // It may train on what it hears elsewhere, but not in Europe.
  url: "wss://streaming.eu.assemblyai.com/v3/ws",
  maxSpeed: 1.25,
  protocol({ url, apiKey, model, terms }) {
    const params = new URLSearchParams({
      sample_rate: String(SAMPLE_RATE),
      encoding: "pcm_s16le",
      speech_model: model,
    })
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
          words?: { end: number }[]
          error_code?: number
        }
        switch (message.type) {
          case "Turn":
            if (!message.transcript) return
            if (message.end_of_turn) events.final(message.transcript, message.words?.at(-1)?.end)
            else events.partial(message.transcript)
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
}
