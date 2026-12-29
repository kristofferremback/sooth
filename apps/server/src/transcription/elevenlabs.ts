import { BYTES_PER_MS, SAMPLE_RATE } from "@sooth/protocol"
import { selectTerms, type Provider } from "./session"

const COMMITTABLE_SILENCE_MS = 400
/**
 * ElevenLabs waits for a pause of 1.5 s by default. Someone who talks without one gets cut after about 36 s, in the
 * middle of a sentence, and words go missing at the cut.
 */
const PAUSE_SECS = 0.8
const EMPTY_COMMITS_AT_STREAM_END = 3
const FAILURES = new Set([
  "error",
  "auth_error",
  "quota_exceeded",
  "rate_limited",
  "resource_exhausted",
  "queue_overflow",
  "session_time_limit_exceeded",
  "invalid_request",
  "chunk_size_exceeded",
  "transcriber_error",
  "input_error",
  "unaccepted_terms",
])

interface Word {
  text: string
  /** In seconds, like `end`. */
  start: number
  end: number
}

export const elevenlabs: Provider = {
  label: "ElevenLabs",
  url: "wss://api.elevenlabs.io/v1/speech-to-text/realtime",
  // Undocumented; 4 is our assumption.
  maxSpeed: 4,
  protocol({ url, apiKey, model, terms }) {
    const params = new URLSearchParams({
      model_id: model,
      commit_strategy: "vad",
      vad_silence_threshold_secs: String(PAUSE_SECS),
      include_timestamps: "true",
    })
    for (const term of selectTerms(terms, { maxTerms: 100, maxLength: 50, maxTotal: 1000 })) {
      params.append("keyterms", term)
    }
    const audioChunk = (audio: Uint8Array, commit: boolean) =>
      JSON.stringify({
        message_type: "input_audio_chunk",
        audio_base_64: Buffer.from(audio).toString("base64"),
        commit,
        sample_rate: SAMPLE_RATE,
      })
    const commitSilence = audioChunk(new Uint8Array(COMMITTABLE_SILENCE_MS * BYTES_PER_MS), true)
    let heardMs = 0
    /** Since the last audio or the last words. */
    let emptyCommits = 0
    return {
      url: `${url}?${params}`,
      headers: { "xi-api-key": apiKey },
      flushMessages: Array.from({ length: EMPTY_COMMITS_AT_STREAM_END + 1 }, () => commitSilence),
      encodeAudio(audio) {
        heardMs += audio.length / BYTES_PER_MS
        emptyCommits = 0
        return audioChunk(audio, false)
      },
      handleMessage(raw, events) {
        const {
          message_type: type = "",
          text,
          words,
        } = raw as { message_type?: string; text?: string; words?: Word[] | null }
        if (FAILURES.has(type)) return events.failed(type)
        const countEmptyCommit = () => {
          if (++emptyCommits < EMPTY_COMMITS_AT_STREAM_END) return
          // All the audio has been committed, so what is still a partial was made up in the silence too.
          events.partial("")
          events.streamEnded()
        }
        switch (type) {
          case "partial_transcript":
            if (text) events.partial(text)
            return
          case "committed_transcript":
            // Text comes again with timestamps, and becomes final then.
            if (text) events.partial(text)
            else countEmptyCommit()
            return
          case "committed_transcript_with_timestamps": {
            if (!text) return
            if (!words?.length) return events.final(text)
            // The model sometimes makes up a word in the silence that flushes it, like "Ja." or "Där.".
            const spoken = words.filter(({ start }) => start * 1000 < heardMs)
            const end = spoken.at(-1)?.end
            events.final(spoken.map((word) => word.text).join("").trim(), end === undefined ? heardMs : end * 1000)
            if (spoken.length) emptyCommits = 0
            else countEmptyCommit()
            return
          }
          case "commit_throttled":
          case "insufficient_audio_activity":
            events.streamEnded()
        }
      },
    }
  },
}
