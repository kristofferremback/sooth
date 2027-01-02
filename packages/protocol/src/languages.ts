import type { TranscriptionModel } from "./settings"

// What the companies say that their models understand, on 1 January 2027:
// https://elevenlabs.io/docs/overview/capabilities/speech-to-text
// https://developers.deepgram.com/docs/multilingual-code-switching
// https://assemblyai.com/docs/getting-started/models.md
// https://docs.soniox.com/stt/concepts/supported-languages

const list = (names: string) => names.trim().split(/,\s*/)

/** Each maker's models hear the same ones, live or not. */
const SCRIBE = list(`
  Afrikaans, Amharic, Arabic, Armenian, Assamese, Asturian, Azerbaijani, Belarusian, Bengali, Bosnian, Bulgarian,
  Burmese, Cantonese, Catalan, Cebuano, Chichewa, Chinese (Mandarin), Croatian, Czech, Danish, Dutch, English,
  Estonian, Filipino (Tagalog), Finnish, French, Fulah, Galician, Ganda, Georgian, German, Greek, Gujarati, Hausa,
  Hebrew, Hindi, Hungarian, Icelandic, Igbo, Indonesian, Irish, Italian, Japanese, Javanese, Kabuverdianu, Kannada,
  Kazakh, Khmer, Korean, Kurdish, Kyrgyz, Lao, Latvian, Lingala, Lithuanian, Luo, Luxembourgish, Macedonian, Malay,
  Malayalam, Maltese, Māori, Marathi, Mongolian, Nepali, Northern Sotho, Norwegian, Occitan, Odia, Pashto, Persian,
  Polish, Portuguese, Punjabi, Romanian, Russian, Serbian, Shona, Sindhi, Sinhala, Slovak, Slovenian, Somali, Spanish,
  Swahili, Swedish, Tajik, Tamil, Telugu, Thai, Turkish, Ukrainian, Umbundu, Urdu, Uzbek, Vietnamese, Welsh, Wolof,
  Xhosa, Zulu`)

const NOVA = list(`
  Afrikaans, Arabic, Belarusian, Bengali, Bosnian, Bulgarian, Cantonese, Catalan, Chinese (Mandarin), Croatian, Czech,
  Danish, Dutch, English, Estonian, Filipino (Tagalog), Finnish, French, Galician, German, Greek, Gujarati, Hebrew,
  Hindi, Hungarian, Indonesian, Italian, Japanese, Kannada, Korean, Latvian, Lithuanian, Macedonian, Malay, Marathi,
  Norwegian, Persian, Polish, Portuguese, Romanian, Russian, Serbian, Slovak, Slovenian, Spanish, Swedish, Tamil,
  Telugu, Thai, Turkish, Ukrainian, Vietnamese, Xhosa, Zulu`)
const ASSEMBLYAI = list(`
  Afrikaans, Arabic, Cantonese, Catalan, Chinese (Mandarin), Danish, Dutch, English, Estonian, Finnish, French,
  Galician, German, Hebrew, Hindi, Italian, Japanese, Korean, Marathi, Norwegian, Persian, Portuguese, Romanian,
  Russian, Spanish, Swedish, Turkish, Urdu, Vietnamese, Xhosa, Zulu`)
const SONIOX = list(`
  Afrikaans, Albanian, Arabic, Azerbaijani, Basque, Belarusian, Bengali, Bosnian, Bulgarian, Catalan,
  Chinese (Mandarin), Croatian, Czech, Danish, Dutch, English, Estonian, Filipino (Tagalog), Finnish, French, Galician,
  German, Greek, Gujarati, Hebrew, Hindi, Hungarian, Icelandic, Indonesian, Italian, Japanese, Kannada, Kazakh, Korean,
  Latvian, Lithuanian, Macedonian, Malay, Malayalam, Marathi, Norwegian, Persian, Polish, Portuguese, Punjabi,
  Romanian, Russian, Serbian, Slovak, Slovenian, Spanish, Sundanese, Swahili, Swedish, Tamil, Telugu, Thai, Turkish,
  Ukrainian, Urdu, Uzbek, Vietnamese, Welsh`)

const LANGUAGES: Record<TranscriptionModel, string[]> = {
  "elevenlabs/scribe-v3-live": SCRIBE,
  "elevenlabs/scribe-v3": SCRIBE,
  "assemblyai/stt-3.7-realtime": ASSEMBLYAI,
  "assemblyai/universal-3.6-pro": ASSEMBLYAI,
  "soniox/stt-rt-v6": SONIOX,
  "soniox/stt-async-v6": SONIOX,
  "deepgram/nova-3": NOVA,
  "deepgram/nova-3-prerecorded": NOVA,
}

/** Each with its code, which has two letters when there is one that does. */
const CODES = new Map(
  list(`
  Afrikaans af, Albanian sq, Amharic am, Arabic ar, Armenian hy, Assamese as, Asturian ast, Azerbaijani az, Basque eu,
  Belarusian be, Bengali bn, Bosnian bs, Bulgarian bg, Burmese my, Cantonese yue, Catalan ca, Cebuano ceb, Chichewa ny,
  Chinese (Mandarin) zh, Croatian hr, Czech cs, Danish da, Dutch nl, English en, Estonian et, Filipino (Tagalog) tl,
  Finnish fi, French fr, Fulah ff, Galician gl, Ganda lg, Georgian ka, German de, Greek el, Gujarati gu, Hausa ha,
  Hebrew he, Hindi hi, Hungarian hu, Icelandic is, Igbo ig, Indonesian id, Irish ga, Italian it, Japanese ja,
  Javanese jv, Kabuverdianu kea, Kannada kn, Kazakh kk, Khmer km, Korean ko, Kurdish ku, Kyrgyz ky, Lao lo, Latvian lv,
  Lingala ln, Lithuanian lt, Luo luo, Luxembourgish lb, Macedonian mk, Malay ms, Malayalam ml, Maltese mt, Māori mi,
  Marathi mr, Mongolian mn, Nepali ne, Northern Sotho nso, Norwegian no, Occitan oc, Odia or, Pashto ps, Persian fa,
  Polish pl, Portuguese pt, Punjabi pa, Romanian ro, Russian ru, Serbian sr, Shona sn, Sindhi sd, Sinhala si, Slovak sk,
  Slovenian sl, Somali so, Spanish es, Sundanese su, Swahili sw, Swedish sv, Tajik tg, Tamil ta, Telugu te, Thai th,
  Turkish tr, Ukrainian uk, Umbundu umb, Urdu ur, Uzbek uz, Vietnamese vi, Welsh cy, Wolof wo, Xhosa xh, Zulu zu`).map(
    (entry) => {
      const at = entry.lastIndexOf(" ")
      return [entry.slice(0, at), entry.slice(at + 1)]
    },
  ),
)
const NAMES = new Map([...CODES].map(([name, code]) => [code, name]))

/** The ones that most of them understand come first. */
const ALL = [...new Set(Object.values(LANGUAGES).flat())]
  .map((name) => ({ name, models: Object.values(LANGUAGES).filter((names) => names.includes(name)).length }))
  .sort((a, b) => b.models - a.models || (a.name < b.name ? -1 : 1))
  .map(({ name }) => name)

export const languagesOf = (model: TranscriptionModel) => LANGUAGES[model]
export const languageCodesOf = (model: TranscriptionModel) => new Set(LANGUAGES[model].map(codeOfLanguage))

export const codeOfLanguage = (name: string) => CODES.get(name)!
/** Undefined when it isn't one that any of them lists. */
export const nameOfLanguage = (code: string) => NAMES.get(code)

/** Those that someone may be typing the name of, the likeliest first. */
export function findLanguages(typed: string): string[] {
  const start = plain(typed)
  if (!start) return []
  const inside = (name: string) =>
    plain(name)
      .split(/[ ()]+/)
      .some((part) => part.startsWith(start))
  return [...new Set([...ALL.filter((name) => plain(name).startsWith(start)), ...ALL.filter(inside)])]
}

export const findLanguage = (typed: string): string | null => findLanguages(typed)[0] ?? null

/** Māori is found without the line on it. */
const plain = (name: string) => name.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")

/** Under the name of a model: whether it understands the language that someone looks for. */
export function describeLanguages(model: TranscriptionModel, language: string | null): string {
  const languages = LANGUAGES[model]
  if (!language) return `${languages.length} languages`
  return languages.includes(language) ? `Understands ${language}` : `Doesn’t understand ${language}`
}
