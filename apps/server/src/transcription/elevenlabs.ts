import { BYTES_PER_MS, SAMPLE_RATE } from "@sooth/protocol"
import { toWav } from "../pcm"
import { ask } from "./pieces"
import { restrictTo, selectTerms, type Provider, type SpokenLanguages, type SpokenWord } from "./session"

const COMMITTABLE_SILENCE_MS = 400
/**
 * ElevenLabs waits for a pause of 1.5 s by default. Someone who talks without one gets cut after about 36 s, in the
 * middle of a sentence, and words go missing at the cut.
 */
const PAUSE_SECS = 0.8
const EMPTY_COMMITS_AT_STREAM_END = 3
/** A lone "Ja." takes about 200 ms to say. The ones the model makes up last 1 to 80 ms. */
const SHORTEST_SPOKEN_COMMIT_MS = 100
const KEYTERM_LIMITS = { maxTerms: 100, maxLength: 50, maxTotal: 1000 }
/** The one for pieces refuses a piece because of a term with one of these, or with more than five words. */
const FORBIDDEN = /[<>{}[\]\\]|( .*){5}/
/** It hears these, but refuses them together with another one. */
const UNNAMEABLE = new Set(["ceb", "ff", "kea", "ln", "luo", "ny", "umb"])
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
  type?: string
  /** In seconds, like `end`. Drafts don't have them at first. */
  start?: number | null
  end?: number | null
  speaker_id?: string | null
}

/** It hears no others than these, or any when there are none. */
const languagesToName = (languages: SpokenLanguages) => {
  const codes = restrictTo(languages)
  return codes.some((code) => UNNAMEABLE.has(code)) ? [] : codes
}

export const elevenlabs: Provider = {
  label: "ElevenLabs",
  url: "wss://api.elevenlabs.io/v1/speech-to-text/realtime",
  // Undocumented; 4 is our assumption.
  maxSpeed: 4,
  piecesUrl: "https://api.elevenlabs.io/v1/speech-to-text",
  protocol({ url, apiKey, model, terms, languages, tellVoicesApart }) {
    const params = new URLSearchParams({
      model_id: model,
      commit_strategy: "vad",
      vad_silence_threshold_secs: String(PAUSE_SECS),
      // With voices come times as well.
      ...(tellVoicesApart ? { diarize: "true" } : { include_timestamps: "true" }),
      include_language_detection: "true",
    })
    const [first, ...others] = languagesToName(languages)
    if (first) params.set("language_code", first)
    for (const code of others) params.append("secondary_languages", code)
    const detailed = tellVoicesApart ? "diarized_transcript" : "committed_transcript_with_timestamps"
    const wordsOf = (words?: Word[] | null) => (tellVoicesApart && words ? spokenWords(words) : undefined)
    const keyterms = selectTerms(terms, KEYTERM_LIMITS)
    for (const term of keyterms) params.append("keyterms", term)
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
      flushMs: (EMPTY_COMMITS_AT_STREAM_END + 1) * COMMITTABLE_SILENCE_MS,
      usdPerHour: keyterms.length ? 0.27 : 0.22,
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
          language_code: language,
          from_speaker_id: from,
          to_speaker_id: to,
        } = raw as {
          message_type?: string
          text?: string
          words?: Word[] | null
          language_code?: string
          from_speaker_id?: string
          to_speaker_id?: string
        }
        if (FAILURES.has(type)) return events.failed(type)
        const countEmptyCommit = () => {
          if (++emptyCommits < EMPTY_COMMITS_AT_STREAM_END) return
          // All the audio has been committed, so what is still a partial was made up in the silence too.
          events.partial("")
          events.streamEnded()
        }
        switch (type) {
          case "partial_transcript":
            if (text) events.partial(text, wordsOf(words))
            return
          case "committed_transcript":
            // It comes again with timestamps or voices, and becomes final then. Voices take a while, so that an empty one can
            // be here before the words of an earlier one.
            if (tellVoicesApart) return
            if (text) events.partial(text)
            else countEmptyCommit()
            return
          case "speakers_merged":
            if (from && to) events.sameVoice(from, to)
            return
          case detailed: {
            if (!text) return tellVoicesApart ? countEmptyCommit() : undefined
            if (!words) return events.final(text, undefined, undefined, language)
            // The model sometimes makes up a word in silence, like "Ja." or "Där.", mostly in what flushes it. It is
            // mostly after the audio, too short to have been said, or has no timing at all. A real word that is cut off at
            // the end of the audio ends at most 60 ms after it.
            const heard = words.filter(({ start, end }) => (((start ?? 0) + (end ?? 0)) / 2) * 1000 < heardMs)
            const startMs = (heard[0]?.start ?? 0) * 1000
            const endMs = (heard.at(-1)?.end ?? 0) * 1000
            if (endMs - startMs < SHORTEST_SPOKEN_COMMIT_MS) {
              events.partial("")
              return countEmptyCommit()
            }
            events.final(
              heard
                .map((word) => word.text)
                .join("")
                .trim(),
              endMs,
              wordsOf(heard),
              language,
            )
            emptyCommits = 0
            return
          }
          case "commit_throttled":
          case "insufficient_audio_activity":
            events.streamEnded()
        }
      },
    }
  },
  pieces({ url, apiKey, model, terms, languages }) {
    const allowed = terms.filter((term) => !FORBIDDEN.test(term))
    const keyterms = selectTerms(allowed, KEYTERM_LIMITS)
    const [first, ...others] = languagesToName(languages)
    return {
      usdPerHour: keyterms.length ? 0.25 : 0.2,
      async hear(pcm, signal) {
        const body = new FormData()
        body.set("model_id", model)
        body.set("file", toWav(pcm), "said.wav")
        body.set("timestamps_granularity", "word")
        body.set("tag_audio_events", "false")
        for (const term of keyterms) body.append("keyterms", term)
        if (first) body.set("language_code", first)
        for (const code of others) body.append("secondary_language_codes", code)
        const answer = await ask<{ language_code?: string; words?: Word[] }>(url, {
          method: "POST",
          headers: { "xi-api-key": apiKey },
          body,
          signal,
        })
        // It says which language it was told, which is no news.
        return { words: answer.words ?? [], language: first ? undefined : answer.language_code }
      },
    }
  },
}

function spokenWords(words: Word[]): SpokenWord[] {
  const spoken: SpokenWord[] = []
  let space = ""
  for (const { type, text, start, end, speaker_id: voice } of words) {
    if (type === "spacing") {
      space += text
      continue
    }
    spoken.push({ text: space + text, startMs: inMs(start), endMs: inMs(end), voice: voice ?? undefined })
    space = ""
  }
  return spoken
}

const inMs = (seconds?: number | null) => (typeof seconds === "number" ? seconds * 1000 : undefined)
