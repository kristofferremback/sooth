import * as z from "zod"
import {
  CLEANUP_LEVELS,
  CLEANUP_MODELS,
  INSTRUCTIONS_MAX_LENGTH,
  MISHEARINGS_MAX,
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

export const wordSchema = z.string().trim().min(1).max(WORD_MAX_LENGTH)

export const settingsSchema = z.object({
  words: z.array(wordSchema).max(WORDS_MAX),
  /** What some of the words were heard as before. */
  mishearings: z.array(z.object({ word: wordSchema, heard: wordSchema })).max(MISHEARINGS_MAX),
  transcriptionModel: transcriptionModelSchema,
  /** Leaves out what quieter people say, and the TV. Only for models that tell voices apart. */
  onlyMyVoice: z.boolean(),
  cleanupModel: cleanupModelSchema,
  cleanupLevel: cleanupLevelSchema,
  /** What the user wants from the tidy-up, in their own words. It wins over the level's rules. */
  cleanupInstructions: z.string().trim().max(INSTRUCTIONS_MAX_LENGTH),
})
export type Settings = z.infer<typeof settingsSchema>
export type Mishearing = Settings["mishearings"][number]
export type SettingsPatch = Partial<Omit<Settings, "words" | "mishearings">>

export interface WordsChange {
  add?: string[]
  remove?: string[]
}
