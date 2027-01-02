import * as z from "zod"
import {
  CLEANUP_LEVELS,
  CLEANUP_MODELS,
  INSTRUCTIONS_MAX_LENGTH,
  MISHEARINGS_MAX,
  OWN_MODEL,
  PROMPT_MAX_LENGTH,
  TRANSCRIPTION_MODELS,
  WORD_MAX_LENGTH,
  WORDS_MAX,
} from "./models"

const ids = <T extends { id: string }>(models: readonly T[]) => models.map((m) => m.id) as [T["id"], ...T["id"][]]
export const transcriptionModelSchema = z.enum(ids(TRANSCRIPTION_MODELS))
export const cleanupModelSchema = z.enum(ids(CLEANUP_MODELS))
export const cleanupLevelSchema = z.enum(ids(CLEANUP_LEVELS))

/** What made a recording, which nobody can choose from the lists when it was their own. */
export const usedTranscriptionSchema = z.enum([...transcriptionModelSchema.options, OWN_MODEL.id])
export const usedCleanupSchema = z.enum([...cleanupModelSchema.options, OWN_MODEL.id])

export type TranscriptionModel = z.infer<typeof transcriptionModelSchema>
export type CleanupModel = z.infer<typeof cleanupModelSchema>
export type UsedTranscription = z.infer<typeof usedTranscriptionSchema>
export type UsedCleanup = z.infer<typeof usedCleanupSchema>
export type CleanupLevel = z.infer<typeof cleanupLevelSchema>

export const wordSchema = z.string().trim().min(1).max(WORD_MAX_LENGTH)

export const promptSchema = z.string().trim().max(PROMPT_MAX_LENGTH)

export const settingsSchema = z.object({
  words: z.array(wordSchema).max(WORDS_MAX),
  /** What some of the words were heard as before. */
  mishearings: z.array(z.object({ word: wordSchema, heard: wordSchema })).max(MISHEARINGS_MAX),
  transcriptionModel: transcriptionModelSchema,
  /** Leaves out what quieter people say, and the TV. Only for models that tell voices apart. */
  onlyMyVoice: z.boolean(),
  /** The codes of those that someone speaks, see languages.ts. */
  languages: z.array(z.string().regex(/^[a-z]{2,3}$/)).max(200),
  /** They said so themselves, so nothing is heard as another one. Otherwise Sooth found out, and there may be more. */
  onlyLanguages: z.boolean(),
  cleanupModel: cleanupModelSchema,
  cleanupLevel: cleanupLevelSchema,
  /** What the user wants from the tidy-up, in their own words. It wins over the level's rules. */
  cleanupInstructions: z.string().trim().max(INSTRUCTIONS_MAX_LENGTH),
  /** Each takes the place of one of Sooth's own prompts, whole. Empty for Sooth's. See `Prompts`. */
  tidyUpPrompt: promptSchema,
  changePrompt: promptSchema,
  learnPrompt: promptSchema,
})
export type Settings = z.infer<typeof settingsSchema>
export type Mishearing = Settings["mishearings"][number]
export type SettingsPatch = Partial<Omit<Settings, "words" | "mishearings" | "languages" | "onlyLanguages">>

/** What `GET /api/prompts` answers: what the models are told when someone hasn't written their own. */
export interface Prompts {
  /** For each level. */
  tidyUp: Record<Exclude<CleanupLevel, "off">, string>
  /** Whether what was said is an order about the selected text, and then the text after it. */
  change: string
  /** Whether a corrected word is a name to remember. */
  learn: string
}

export interface WordsChange {
  add?: string[]
  remove?: string[]
}
