import type { TranscriptionModel } from "./settings"

// What the companies say that their models understand, on 1 January 2027:
// https://elevenlabs.io/docs/overview/capabilities/speech-to-text
// https://developers.deepgram.com/docs/multilingual-code-switching
// https://assemblyai.com/docs/getting-started/models.md
// https://docs.soniox.com/stt/concepts/supported-languages

const list = (names: string) => names.trim().split(/,\s*/)

const LANGUAGES: Record<TranscriptionModel, string[]> = {
  "elevenlabs/scribe-v3-live": list(`
    Afrikaans, Amharic, Arabic, Armenian, Assamese, Asturian, Azerbaijani, Belarusian, Bengali, Bosnian, Bulgarian,
    Burmese, Cantonese, Catalan, Cebuano, Chichewa, Chinese (Mandarin), Croatian, Czech, Danish, Dutch, English,
    Estonian, Filipino (Tagalog), Finnish, French, Fulah, Galician, Ganda, Georgian, German, Greek, Gujarati, Hausa,
    Hebrew, Hindi, Hungarian, Icelandic, Igbo, Indonesian, Irish, Italian, Japanese, Javanese, Kabuverdianu, Kannada,
    Kazakh, Khmer, Korean, Kurdish, Kyrgyz, Lao, Latvian, Lingala, Lithuanian, Luo, Luxembourgish, Macedonian, Malay,
    Malayalam, Maltese, Māori, Marathi, Mongolian, Nepali, Northern Sotho, Norwegian, Occitan, Odia, Pashto, Persian,
    Polish, Portuguese, Punjabi, Romanian, Russian, Serbian, Shona, Sindhi, Sinhala, Slovak, Slovenian, Somali, Spanish,
    Swahili, Swedish, Tajik, Tamil, Telugu, Thai, Turkish, Ukrainian, Umbundu, Urdu, Uzbek, Vietnamese, Welsh, Wolof,
    Xhosa, Zulu`),
  "deepgram/nova-3": list(`
    Afrikaans, Arabic, Belarusian, Bengali, Bosnian, Bulgarian, Cantonese, Catalan, Chinese (Mandarin), Croatian, Czech,
    Danish, Dutch, English, Estonian, Filipino (Tagalog), Finnish, French, Galician, German, Greek, Gujarati, Hebrew,
    Hindi, Hungarian, Indonesian, Italian, Japanese, Kannada, Korean, Latvian, Lithuanian, Macedonian, Malay, Marathi,
    Norwegian, Persian, Polish, Portuguese, Romanian, Russian, Serbian, Slovak, Slovenian, Spanish, Swedish, Tamil,
    Telugu, Thai, Turkish, Ukrainian, Vietnamese, Xhosa, Zulu`),
  "assemblyai/stt-3.7-realtime": list(`
    Afrikaans, Arabic, Cantonese, Catalan, Chinese (Mandarin), Danish, Dutch, English, Estonian, Finnish, French,
    Galician, German, Hebrew, Hindi, Italian, Japanese, Korean, Marathi, Norwegian, Persian, Portuguese, Romanian,
    Russian, Spanish, Swedish, Turkish, Urdu, Vietnamese, Xhosa, Zulu`),
  "soniox/stt-rt-v6": list(`
    Afrikaans, Albanian, Arabic, Azerbaijani, Basque, Belarusian, Bengali, Bosnian, Bulgarian, Catalan,
    Chinese (Mandarin), Croatian, Czech, Danish, Dutch, English, Estonian, Filipino (Tagalog), Finnish, French, Galician,
    German, Greek, Gujarati, Hebrew, Hindi, Hungarian, Icelandic, Indonesian, Italian, Japanese, Kannada, Kazakh, Korean,
    Latvian, Lithuanian, Macedonian, Malay, Malayalam, Marathi, Norwegian, Persian, Polish, Portuguese, Punjabi,
    Romanian, Russian, Serbian, Slovak, Slovenian, Spanish, Sundanese, Swahili, Swedish, Tamil, Telugu, Thai, Turkish,
    Ukrainian, Urdu, Uzbek, Vietnamese, Welsh`),
}

/** The ones that most of them understand come first. */
const ALL = [...new Set(Object.values(LANGUAGES).flat())]
  .map((name) => ({ name, models: Object.values(LANGUAGES).filter((names) => names.includes(name)).length }))
  .sort((a, b) => b.models - a.models || (a.name < b.name ? -1 : 1))
  .map(({ name }) => name)

export const languagesOf = (model: TranscriptionModel) => LANGUAGES[model]

/** The first one that someone may be typing the name of. */
export function findLanguage(typed: string): string | null {
  const start = plain(typed)
  if (!start) return null
  const inside = (name: string) =>
    plain(name)
      .split(/[ ()]+/)
      .some((part) => part.startsWith(start))
  return ALL.find((name) => plain(name).startsWith(start)) ?? ALL.find(inside) ?? null
}

/** Māori is found without the line on it. */
const plain = (name: string) => name.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")

/** Under the name of a model: whether it understands the language that someone looks for. */
export function describeLanguages(model: TranscriptionModel, language: string | null): string {
  const languages = LANGUAGES[model]
  if (!language) return `${languages.length} languages`
  return languages.includes(language) ? `Understands ${language}` : `Doesn’t understand ${language}`
}
