import * as z from "zod"
import { CORRECTED_SENTENCE_MAX } from "./models"
import { cleanupModelSchema, promptSchema, wordSchema } from "./settings"

/** `POST /api/learn`: what someone changed in a text after Sooth typed it, to find out whether a word was misheard. */
export const correctionSchema = z.object({
  heard: wordSchema,
  written: wordSchema,
  /** Where it is, as it is now. */
  sentence: z.string().trim().max(CORRECTED_SENTENCE_MAX),
  cleanupModel: cleanupModelSchema.optional(),
  learnPrompt: promptSchema.default(""),
})
export type Correction = z.input<typeof correctionSchema>

export interface Lesson {
  /** Null when there is nothing to learn from it. */
  word: string | null
  /** What the word was misheard as. Null when other words were changed with it, or only its capitals. */
  heard: string | null
}
