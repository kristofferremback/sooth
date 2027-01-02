import type { RequestKind } from "./api"
import type { Settings, TranscriptionModel, WordsChange } from "./settings"

// Without the schemas, so that the Android app can have the lists without loading them.

/** One that isn't `live` mishears less, but shows no words while someone talks. */
export const TRANSCRIPTION_MODELS = [
  { id: "elevenlabs/scribe-v3-live", name: "ElevenLabs Scribe v3 Live", live: true, tellsVoicesApart: true },
  { id: "elevenlabs/scribe-v3", name: "ElevenLabs Scribe v3", live: false, tellsVoicesApart: false },
  { id: "assemblyai/stt-3.7-realtime", name: "AssemblyAI 3.7 Live", live: true, tellsVoicesApart: false },
  { id: "assemblyai/universal-3.6-pro", name: "AssemblyAI Universal 3.6 Pro", live: false, tellsVoicesApart: false },
  { id: "soniox/stt-rt-v6", name: "Soniox v6 Live", live: true, tellsVoicesApart: true },
  { id: "soniox/stt-async-v6", name: "Soniox v6", live: false, tellsVoicesApart: false },
  { id: "deepgram/nova-3", name: "Deepgram Nova-3 Live", live: true, tellsVoicesApart: false },
  { id: "deepgram/nova-3-prerecorded", name: "Deepgram Nova-3", live: false, tellsVoicesApart: false },
] as const
/** The same ones under who makes them, where their names don't have to say that. */
export const TRANSCRIPTION_MAKERS = ["ElevenLabs", "AssemblyAI", "Soniox", "Deepgram"].map((maker) => ({
  maker,
  models: TRANSCRIPTION_MODELS.filter(({ name }) => name.startsWith(maker)).map((model) => ({
    ...model,
    name: model.name.slice(maker.length + 1),
  })),
}))
export const CLEANUP_MODELS = [
  { id: "openai/gpt-6-luna", name: "GPT-6 Luna" },
  { id: "anthropic/claude-haiku-5.5", name: "Claude Haiku 5.5" },
] as const
/** What takes the place of both in a recording that someone's own models made. */
export const OWN_MODEL = { id: "own", name: "Your own models" } as const
/** `full` removes filler and applies self-corrections, `light` only punctuates, `off` keeps the transcript as heard. */
export const CLEANUP_LEVELS = [
  { id: "full", name: "Full", description: "Leaves out filler words and follows you when you correct yourself." },
  { id: "light", name: "Light", description: "Adds punctuation and capitals, and keeps every word." },
  { id: "off", name: "Off", description: "Gives you the words exactly as they were heard." },
] as const

/** For the middle of a sentence. */
export const DEVICE_KINDS: Record<RequestKind, string> = {
  cli: "terminal",
  android: "phone",
  mac: "Mac",
  linux: "computer",
  browser: "browser",
}

export const WORDS_MAX = 100
export const WORD_MAX_LENGTH = 50
/** For one word, the latest ones. */
export const HEARD_AS_MAX = 3
/** For a word that someone corrected. */
export const CORRECTED_SENTENCE_MAX = 500
export const MISHEARINGS_MAX = WORDS_MAX * HEARD_AS_MAX
export const INSTRUCTIONS_MAX_LENGTH = 2_000
/** Of a whole prompt, in place of one of Sooth's own. */
export const PROMPT_MAX_LENGTH = 12_000
/** Recordings that someone tries their instructions on. */
export const EXAMPLES_MAX = 5

export const DEFAULT_SETTINGS: Settings = {
  words: [],
  mishearings: [],
  transcriptionModel: "assemblyai/universal-3.6-pro",
  onlyMyVoice: false,
  languages: [],
  onlyLanguages: false,
  cleanupModel: "openai/gpt-6-luna",
  cleanupLevel: "full",
  cleanupInstructions: "",
  tidyUpPrompt: "",
  changePrompt: "",
  learnPrompt: "",
}

export const isLive = (model: TranscriptionModel) => TRANSCRIPTION_MODELS.some(({ id, live }) => id === model && live)
/** Without this, `onlyMyVoice` does nothing. */
export const tellsVoicesApart = (model: TranscriptionModel) =>
  TRANSCRIPTION_MODELS.some(({ id, tellsVoicesApart }) => id === model && tellsVoicesApart)
/** Only what some of them say about a take can be learned from it. */
export const tellsLanguage = (model: TranscriptionModel) => model !== "assemblyai/universal-3.6-pro"

/** Capitals don't tell words apart: adding one that is there changes how it is spelled. */
export function changeWords(words: string[], { add = [], remove = [] }: WordsChange): string[] {
  const byKey = new Map(words.map((word) => [word.toLowerCase(), word]))
  for (const word of remove) byKey.delete(word.toLowerCase())
  for (const word of add) byKey.set(word.toLowerCase(), word)
  return [...byKey.values()]
}
