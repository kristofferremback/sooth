import * as z from "zod"

export const TRANSCRIPTION_MODELS = [
  { id: "elevenlabs/scribe-v3-live", name: "ElevenLabs Scribe v3" },
  { id: "deepgram/nova-3", name: "Deepgram Nova-3" },
  { id: "assemblyai/stt-3.7-realtime", name: "AssemblyAI 3.7" },
  { id: "soniox/stt-rt-v6", name: "Soniox v6" },
] as const
export const CLEANUP_MODELS = [
  { id: "openai/gpt-6-luna", name: "GPT-6 Luna" },
  { id: "anthropic/claude-haiku-5.5", name: "Claude Haiku 5.5" },
] as const

const ids = <T extends { id: string }>(models: readonly T[]) => models.map((m) => m.id) as [T["id"], ...T["id"][]]
export const transcriptionModelSchema = z.enum(ids(TRANSCRIPTION_MODELS))
export const cleanupModelSchema = z.enum(ids(CLEANUP_MODELS))
/** `full` removes filler and applies self-corrections, `light` only punctuates, `off` keeps the transcript as heard. */
export const cleanupLevelSchema = z.enum(["full", "light", "off"])

export type TranscriptionModel = z.infer<typeof transcriptionModelSchema>
export type CleanupModel = z.infer<typeof cleanupModelSchema>
export type CleanupLevel = z.infer<typeof cleanupLevelSchema>

export const WORDS_MAX = 100
export const WORD_MAX_LENGTH = 50

const wordSchema = z.string().trim().min(1).max(WORD_MAX_LENGTH)

export const settingsSchema = z.object({
  words: z.array(wordSchema).max(WORDS_MAX),
  transcriptionModel: transcriptionModelSchema,
  cleanupModel: cleanupModelSchema,
  cleanupLevel: cleanupLevelSchema,
})
export type Settings = z.infer<typeof settingsSchema>
/** Words have their own request, `WordsChange`. */
export const settingsPatchSchema = settingsSchema.omit({ words: true }).partial().strict()
export type SettingsPatch = z.infer<typeof settingsPatchSchema>

/** What `POST /api/words` takes. Answers with the settings, or `too_many_words` when there is no room. */
export const wordsChangeSchema = z
  .object({ add: z.array(wordSchema), remove: z.array(wordSchema) })
  .partial()
  .strict()
export type WordsChange = z.infer<typeof wordsChangeSchema>

/** Capitals don't tell words apart: adding one that is there changes how it is spelled. */
export function changeWords(words: string[], { add = [], remove = [] }: WordsChange): string[] {
  const byKey = new Map(words.map((word) => [word.toLowerCase(), word]))
  for (const word of remove) byKey.delete(word.toLowerCase())
  for (const word of add) byKey.set(word.toLowerCase(), word)
  return [...byKey.values()]
}

export const DEFAULT_SETTINGS: Settings = {
  words: [],
  transcriptionModel: "elevenlabs/scribe-v3-live",
  cleanupModel: "openai/gpt-6-luna",
  cleanupLevel: "full",
}
