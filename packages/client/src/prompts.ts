import type { Prompts, Settings, SettingsPatch } from "@sooth/protocol"
import type { PromptSetting } from "./live-settings"

interface PromptJob {
  id: PromptSetting
  name: string
  about: string
  /** What the answer is read by. Without it, there is nothing to read. */
  needs: string[]
}

/** What someone can write a whole prompt for, in place of Sooth's own. */
export const PROMPT_JOBS: readonly PromptJob[] = [
  {
    id: "tidyUpPrompt",
    name: "Tidy up",
    about: "For both Full and Light. What you said comes in <transcript>.",
    needs: [],
  },
  {
    id: "changePrompt",
    name: "Change",
    about: "For when you’ve selected text. That comes in <selected_text>, and what you said in <transcript>.",
    needs: ["<changed>", "<new_text/>"],
  },
  {
    id: "learnPrompt",
    name: "Learn",
    about: "For when you correct a word. It was in <heard>, it is in <written> now, and its sentence is in <sentence>.",
    needs: ["<meaning>", "<word>"],
  },
]

export const WHAT_ELSE_IS_SENT =
  "Your words, your instructions and what’s around the cursor are still added. When Sooth’s own prompt gets better, yours stays as it is."

/** The one that is used when someone hasn't written another. */
function soothsPrompt(prompts: Prompts, id: PromptSetting, level: Settings["cleanupLevel"]): string {
  if (id === "tidyUpPrompt") return prompts.tidyUp[level === "light" ? "light" : "full"]
  return id === "changePrompt" ? prompts.change : prompts.learn
}

/** What someone wrote and hasn't saved. */
export type PromptDrafts = Partial<Record<PromptSetting, string>>

/** One of them while someone writes it. `prompts` is missing until Sooth's own are there. */
export function editPrompt(
  id: PromptSetting,
  prompts: Prompts | null | undefined,
  settings: Settings,
  drafts: PromptDrafts,
) {
  const sooths = prompts ? soothsPrompt(prompts, id, settings.cleanupLevel) : ""
  const saved = settings[id] || sooths
  const typed = drafts[id] ?? saved
  return {
    sooths,
    typed,
    canSave: !!typed.trim() && typed.trim() !== saved.trim(),
    /** The drafts with this text in them, or without any for this one. */
    draft:
      (text: string | null) =>
      ({ [id]: _, ...others }: PromptDrafts): PromptDrafts =>
        text === null || text === saved ? others : { ...others, [id]: text },
    /** Sooth's own is saved as none, so that it gets better by itself. Null for that one. */
    patch: (text: string | null): SettingsPatch => ({
      [id]: !text || text.trim() === sooths.trim() ? "" : text.trim(),
    }),
  }
}

/** What is wrong with it, if anything. It can be saved all the same. */
export function promptProblem({ needs }: PromptJob, text: string): string | null {
  const missing = needs.filter((tag) => !text.includes(tag))
  if (!missing.length) return null
  return `Sooth finds the answer by ${missing.join(" and ")}, so ask for ${missing.length > 1 ? "them" : "it"}.`
}

/** Which of them are someone's own, for the settings. */
export function describePrompts(settings: Settings): string {
  const own = PROMPT_JOBS.filter(({ id }) => settings[id])
  return own.length ? `Yours: ${own.map(({ name }) => name).join(", ")}` : "Sooth’s own"
}
