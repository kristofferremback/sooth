import * as z from "zod"
import {
  CLEANUP_LEVELS,
  CLEANUP_MODELS,
  INSTRUCTIONS_MAX_LENGTH,
  TRANSCRIPTION_MODELS,
  WORD_MAX_LENGTH,
  WORDS_MAX,
} from "./models"

const ids = <T extends { id: string }>(models: readonly T[]) => models.map((m) => m.id) as [T["id"], ...T["id"][]]
export const transcriptionModelSchema = z.enum(ids(TRANSCRIPTION_MODELS))
export const cleanupModelSchema = z.enum(ids(CLEANUP_MODELS))
export const cleanupLevelSchema = z.enum(ids(CLEANUP_LEVELS))

export type TranscriptionModel = z.infer<typeof transcriptionModelSchema>
export type CleanupModel = z.infer<typeof cleanupModelSchema>
export type CleanupLevel = z.infer<typeof cleanupLevelSchema>

const wordSchema = z.string().trim().min(1).max(WORD_MAX_LENGTH)

export const settingsSchema = z.object({
  words: z.array(wordSchema).max(WORDS_MAX),
  transcriptionModel: transcriptionModelSchema,
  cleanupModel: cleanupModelSchema,
  cleanupLevel: cleanupLevelSchema,
  /** What the user wants from the tidy-up, in their own words. It wins over the level's rules. */
  cleanupInstructions: z.string().trim().max(INSTRUCTIONS_MAX_LENGTH),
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

export const DEFAULT_SETTINGS: Settings = {
  words: [],
  transcriptionModel: "elevenlabs/scribe-v3-live",
  cleanupModel: "openai/gpt-6-luna",
  cleanupLevel: "full",
  cleanupInstructions: "",
}
