import { codeOfLanguage, findLanguages, languageCodesOf, nameOfLanguage } from "@sooth/protocol/languages"
import { tellsLanguage, type TRANSCRIPTION_MODELS } from "@sooth/protocol/models"
import type { Settings } from "@sooth/protocol"
import type { IconName } from "./icons"

/** As many as there is room for between the field and a phone's keyboard. */
const SUGGESTIONS = 5

interface Way {
  icon: IconName
  name: string
  about: string
  /** What is added to a model's name where the icon can't be seen. The live ones have it in their names. */
  aloud: string
}

const LIVE: Way = { icon: "live", name: "Live", about: "Shows your words as you talk, but mishears more.", aloud: "" }
const STANDARD: Way = {
  icon: "precise",
  name: "Standard",
  about: "Mishears less, but shows nothing until you stop.",
  aloud: ", Standard",
}
/** The two ways that models listen. */
export const WAYS = [LIVE, STANDARD]
export const wayOf = ({ live }: Pick<(typeof TRANSCRIPTION_MODELS)[number], "live">) => (live ? LIVE : STANDARD)

/** The ones that Sooth listens for. */
export function spokenLanguages({ languages, transcriptionModel }: Settings) {
  const understood = languageCodesOf(transcriptionModel)
  return languages
    .map((code) => ({ code, name: nameOfLanguage(code) ?? code, understood: understood.has(code) }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function describeSpokenLanguages(settings: Settings): string {
  return (
    spokenLanguages(settings)
      .map(({ name }) => name)
      .join(", ") || "Any"
  )
}

/** How the list of them comes about. */
export function aboutSpokenLanguages({ onlyLanguages, transcriptionModel }: Settings): string {
  if (onlyLanguages) return "Sooth only listens for these."
  const add = "When you add some yourself, it only listens for those."
  return tellsLanguage(transcriptionModel)
    ? `Sooth adds a language once it has heard you speak it a few times. ${add}`
    : `The model that listens now doesn’t tell which language it hears, so Sooth can’t add them for you. ${add}`
}

/** What someone who types the name of a language may want to add, with why there is nothing if there isn't. */
export function suggestLanguages(typed: string, { languages }: Settings) {
  const found = findLanguages(typed)
  const suggestions = found
    .map((name) => ({ name, code: codeOfLanguage(name) }))
    .filter(({ code }) => !languages.includes(code))
    .slice(0, SUGGESTIONS)
  if (!typed.trim() || suggestions.length) return { suggestions, problem: null }
  return { suggestions, problem: found[0] ? `${found[0]} is there already.` : "None of them lists that language." }
}
