import type { Gateway, Piece, Pieces, Settings, SettingsPatch, WordsChange } from "@sooth/protocol"
import {
  changeWords,
  DEFAULT_SETTINGS,
  EXAMPLES_MAX,
  HEARD_AS_MAX,
  isLive,
  PROMPT_MAX_LENGTH,
  WORDS_MAX,
} from "@sooth/protocol/models"
import { isSamePhrase, SNIPPETS_MAX, type Snippet } from "@sooth/protocol/snippets"
import { ApiRequestError, type Api } from "./api"
import type { WordCount } from "./word-count"

/** Seals and opens what the devices of an account write for each other. `PieceBox` in @sooth/crypto is one. */
export interface PieceKeys {
  idOf(name: string): Promise<string>
  seal(id: string, version: number, text: string): Promise<string>
  open(id: string, version: number, sealed: string): Promise<string>
}

/** `addedAt` has a fraction, which keeps words that were added together in order. */
interface Word {
  kind: "word"
  word: string
  addedAt: number
  /** The latest first. */
  heardAs?: string[]
}

/** Something someone speaks, or doesn't. */
interface Language {
  kind: "language"
  code: string
  /** In how many takes. It isn't counted past what it takes to be sure. */
  heard: number
  /** Whether they added it or removed it themselves. */
  use?: boolean
}
/** A model now and then takes one language for another. */
const SURE_AFTER_TAKES = 3

/** Someone's own models, for every device of theirs. */
export interface LinkedGateway extends Gateway {
  /** Without it, Sooth's models are used and the link is only kept. */
  on: boolean
  /** Whether Sooth's models do it while theirs can't be reached. */
  meanwhile: boolean
}

/** A whole prompt in place of one of Sooth's. Each has a piece to itself, as it can fill one. */
const PROMPT_SETTINGS = ["tidyUpPrompt", "changePrompt", "learnPrompt"] as const
export type PromptSetting = (typeof PROMPT_SETTINGS)[number]
/** What fits in a piece, in UTF-8 with what is around it. */
const PROMPT_MAX_BYTES = 16_000

/** What is in the pieces that settings are kept in. The Android app also reads them, in AccountSettings.kt. */
type Content =
  | Word
  /** Only what someone chose, so that new defaults reach everyone else. */
  | ({ kind: "choices" } & Omit<SettingsPatch, "cleanupInstructions" | PromptSetting>)
  | Language
  | { kind: "instructions"; text: string }
  | { kind: "prompt"; setting: PromptSetting; text: string }
  | ({ kind: "gateway" } & LinkedGateway)
  | ({ kind: "snippet"; addedAt: number } & Snippet)
  | { kind: "example"; recordingId: string; addedAt: number }
  | ({ kind: "wordCount" } & WordCount)

interface Known {
  version: number
  /** Null when it was deleted, or can't be opened. */
  content: Content | null
  unopened?: true
}

/** The pieces that a device keeps, opened, by their ids. */
export type KeptPieces = [id: string, known: Known][]

/** Gives the content that it was given when there is nothing to change. */
interface Edit {
  name: string
  next(now: Content | null): Content | null
}

/** What is apart from the settings doesn't go to the server with every take. */
interface State {
  settings: Settings
  snippets: Snippet[]
  examples: string[]
  gateway: LinkedGateway | null
  wordCount: WordCount | null
}

interface PendingChange {
  apply(state: State): State
  send(): Promise<void>
}

/**
 * The account's settings, which are kept in sealed pieces. A change shows before the server has it, and rejects, with
 * the old value back, when it can't be saved. Fits React's `useSyncExternalStore`.
 */
export class LiveSettings {
  private readonly known = new Map<string, Known>()
  /** Everything up to this one is known. */
  private number = 0
  private pending: PendingChange[] = []
  private shown: State = { settings: DEFAULT_SETTINGS, snippets: [], examples: [], gateway: null, wordCount: null }
  private queue: Promise<void> = Promise.resolve()
  private readonly listeners = new Set<() => void>()

  private constructor(
    private readonly api: Api,
    private readonly keys: PieceKeys,
  ) {}

  /** With the number that these settings go up to. */
  static async load(api: Api, keys: PieceKeys): Promise<{ settings: LiveSettings; number: number }> {
    const settings = new LiveSettings(api, keys)
    return { settings, number: await settings.pull() }
  }

  /** As they were when they were kept, until they are pulled. */
  static resume(api: Api, keys: PieceKeys, kept: KeptPieces): LiveSettings {
    const settings = new LiveSettings(api, keys)
    for (const [id, known] of kept) settings.known.set(id, known)
    settings.show()
    return settings
  }

  /** Without those that couldn't be opened, which may go better the next time. */
  kept = (): KeptPieces => [...this.known].filter(([, { unopened }]) => !unopened)

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  get = () => this.shown.settings
  getSnippets = () => this.shown.snippets
  /** The recordings that someone tries their instructions on. */
  getExamples = () => this.shown.examples
  /** Null when there is none. One that is off is there. */
  getGateway = () => this.shown.gateway
  getWordCount = () => this.shown.wordCount
  /** Or only when someone has stopped talking. */
  getShowsWords = () => this.shown.gateway?.on || isLive(this.shown.settings.transcriptionModel)

  change = (patch: SettingsPatch): Promise<void> => {
    const { cleanupInstructions: text, tidyUpPrompt, changePrompt, learnPrompt, ...choices } = patch
    const edits: Edit[] = []
    for (const setting of PROMPT_SETTINGS) {
      const text = patch[setting]
      if (text === undefined) continue
      const content = { kind: "prompt", setting, text } as const
      if (text.length > PROMPT_MAX_LENGTH || utf8Length(JSON.stringify(content)) > PROMPT_MAX_BYTES) {
        return Promise.reject(new ApiRequestError(400, "prompt_too_long", "That prompt is too long to save."))
      }
      edits.push({ name: `prompt|${setting}`, next: () => (text ? content : null) })
    }
    if (text !== undefined) edits.push({ name: "instructions", next: () => ({ kind: "instructions", text }) })
    if (Object.keys(choices).length) {
      edits.push({ name: "choices", next: (now) => ({ ...now, ...choices, kind: "choices" }) as Content })
    }
    return this.save({
      apply: ({ settings, ...others }) => ({ ...others, settings: { ...settings, ...patch } }),
      send: () => this.writeAll(edits),
    })
  }

  changeWords = (change: WordsChange): Promise<void> => {
    const now = Date.now()
    const remove = (change.remove ?? []).map((word): Edit => ({ name: wordName(word), next: () => null }))
    // The last spelling of a word counts.
    const added = new Map((change.add ?? []).map((word) => [wordName(word), word]))
    const add = [...added].map(([name, word], i): Edit => ({
      name,
      next: (known) => {
        if (known?.kind !== "word") return { kind: "word", word, addedAt: now + i / 1_000 }
        return known.word === word ? known : { ...known, word }
      },
    }))
    return this.save({
      apply: ({ settings, ...others }) => ({
        ...others,
        settings: { ...settings, words: changeWords(settings.words, change) },
      }),
      send: async () => {
        this.checkRoom(change)
        await this.writeAll(remove)
        await this.writeAll(add)
      },
    })
  }

  /** Resolves with what takes it back. */
  learn = async (word: string, heard: string | null): Promise<() => Promise<void>> => {
    const name = wordName(word)
    const addedAt = Date.now()
    let before: Content | null = null
    const put = (next: Edit["next"]) => this.save({ apply: (state) => state, send: () => this.write({ name, next }) })
    this.checkRoom({ add: [word] })
    await put((known) => {
      before = known
      const old: Word = known?.kind === "word" ? known : { kind: "word", word, addedAt }
      const heardAs = [...new Set([...(heard ? [heard] : []), ...(old.heardAs ?? [])])].slice(0, HEARD_AS_MAX)
      return { ...old, word, heardAs }
    })
    return () => put(() => before)
  }

  /** What was heard in a take. Nothing is learned once they have said which languages they speak. */
  hearLanguages = async (codes: readonly string[]): Promise<void> => {
    if (this.saved().settings.onlyLanguages) return
    const edits = codes.map((code): Edit => ({
      name: languageName(code),
      next: (known) => {
        const { heard, use } = known?.kind === "language" ? known : { heard: 0 }
        const isSettled = use !== undefined || heard >= SURE_AFTER_TAKES
        return isSettled ? known : { kind: "language", code, heard: heard + 1 }
      },
    }))
    await this.save({ apply: (state) => state, send: () => this.writeAll(edits) })
  }

  addLanguage = (code: string): Promise<void> => this.useLanguage(code, true)
  /** It isn't learned again either. */
  removeLanguage = (code: string): Promise<void> => this.useLanguage(code, false)

  private useLanguage(code: string, use: boolean): Promise<void> {
    return this.save({
      apply: ({ settings, ...others }) => {
        const languages = settings.languages.filter((other) => other !== code)
        return {
          ...others,
          settings: {
            ...settings,
            languages: use ? [...languages, code] : languages,
            onlyLanguages: use || settings.onlyLanguages,
          },
        }
      },
      send: () =>
        this.write({
          name: languageName(code),
          next: (known) => ({ kind: "language", code, heard: known?.kind === "language" ? known.heard : 0, use }),
        }),
    })
  }

  /** `old` is the phrase that it had, when it takes the place of another one. */
  saveSnippet = (snippet: Snippet, old = snippet.phrase): Promise<void> => {
    const { phrase, text } = snippet
    const isOld = (other: Snippet) => isSamePhrase(other.phrase, old)
    const isNew = (other: Snippet) => isSamePhrase(other.phrase, phrase)
    const addedAt = Date.now()
    return this.save({
      apply: ({ snippets, ...others }) => ({
        ...others,
        snippets: snippets.some(isOld)
          ? // Between the two writes of a new phrase, both are saved.
            snippets.filter((other) => isOld(other) || !isNew(other)).map((other) => (isOld(other) ? snippet : other))
          : [...snippets, snippet],
      }),
      send: async () => {
        const now = this.saved().snippets
        const replaced = now.find(isOld)
        if (!replaced && now.length >= SNIPPETS_MAX) {
          throw new ApiRequestError(400, "too_many_snippets", `There is room for ${SNIPPETS_MAX}. Remove one first.`)
        }
        await this.write({
          name: snippetName(phrase),
          next: (known) => {
            const age = replaced ?? (known?.kind === "snippet" ? known : { addedAt })
            return { kind: "snippet", phrase, text, addedAt: age.addedAt }
          },
        })
        if (!isSamePhrase(phrase, old)) await this.write({ name: snippetName(old), next: () => null })
      },
    })
  }

  removeSnippet = (phrase: string): Promise<void> =>
    this.save({
      apply: (state) => ({ ...state, snippets: state.snippets.filter((other) => !isSamePhrase(other.phrase, phrase)) }),
      send: () => this.write({ name: snippetName(phrase), next: () => null }),
    })

  addExample = (recordingId: string): Promise<void> => {
    const addedAt = Date.now()
    return this.save({
      apply: (state) => ({ ...state, examples: [...new Set([...state.examples, recordingId])] }),
      send: async () => {
        const { examples } = this.saved()
        if (examples.length >= EXAMPLES_MAX && !examples.includes(recordingId)) {
          throw new ApiRequestError(400, "too_many_examples", `There is room for ${EXAMPLES_MAX}. Unpin one first.`)
        }
        await this.write({
          name: exampleName(recordingId),
          next: (known) => known ?? { kind: "example", recordingId, addedAt },
        })
      },
    })
  }

  removeExample = (recordingId: string): Promise<void> =>
    this.save({
      apply: (state) => ({ ...state, examples: state.examples.filter((id) => id !== recordingId) }),
      send: () => this.write({ name: exampleName(recordingId), next: () => null }),
    })

  /** In place of the one before. Every device of the account uses it from now on. */
  connectGateway = ({ name, url, secret, certificate }: Gateway): Promise<void> =>
    this.putGateway((now) => ({ name, url, secret, certificate, on: true, meanwhile: now?.meanwhile ?? false }))

  changeGateway = (change: Partial<Pick<LinkedGateway, "on" | "meanwhile">>): Promise<void> =>
    this.putGateway((now) => now && { ...now, ...change })

  disconnectGateway = (): Promise<void> => this.putGateway(() => null)

  saveWordCount = (next: (now: WordCount | null) => WordCount | null): Promise<void> =>
    this.save({
      apply: (state) => state,
      send: () =>
        this.write({
          name: "wordCount",
          next: (known) => {
            const now = known?.kind === "wordCount" ? known : null
            const count = next(now)
            return count === now ? known : count && { ...count, kind: "wordCount" }
          },
        }),
    })

  private putGateway(next: (now: LinkedGateway | null) => LinkedGateway | null): Promise<void> {
    return this.save({
      apply: (state) => ({ ...state, gateway: next(state.gateway) }),
      send: () =>
        this.write({
          name: "gateway",
          next: (known) => {
            const gateway = next(known?.kind === "gateway" ? known : null)
            return gateway && { ...gateway, kind: "gateway" }
          },
        }),
    })
  }

  private checkRoom(change: WordsChange): void {
    if (changeWords(this.saved().settings.words, change).length <= WORDS_MAX) return
    throw new ApiRequestError(400, "too_many_words", `There is room for ${WORDS_MAX} words. Remove some first.`)
  }

  /** What another device changed, or this one. */
  async receive({ id, version, content }: Piece): Promise<void> {
    // An older one that comes later is either late or the server making things up.
    const isNews = () => version > (this.known.get(id)?.version ?? 0)
    if (!isNews()) return
    const opened = content === null ? null : await this.keys.open(id, version, content).catch(() => null)
    if (!isNews()) return
    if (opened !== null) this.known.set(id, { version, content: JSON.parse(opened) as Content })
    else this.known.set(id, { version, content: null, ...(content !== null && { unopened: true }) })
    this.show()
  }

  /** Gives the number that these settings go up to from then on. */
  async pull(): Promise<number> {
    const { number, pieces }: Pieces = await this.api.pieces(this.number)
    await Promise.all(pieces.map((piece) => this.receive(piece)))
    return (this.number = Math.max(this.number, number))
  }

  private async writeAll(edits: Edit[]): Promise<void> {
    // Each of them can fail, and `known` has to have all the others when the change is taken back.
    const results = await Promise.allSettled(edits.map((edit) => this.write(edit)))
    const failed = results.find((result) => result.status === "rejected")
    if (failed) throw failed.reason
  }

  /** When another device was first, the same change is made to what that one wrote. */
  private async write({ name, next }: Edit): Promise<void> {
    const id = await this.keys.idOf(name)
    for (;;) {
      const known = this.known.get(id) ?? { version: 0, content: null }
      const content = next(known.content)
      if (content === known.content) return
      const version = known.version + 1
      const sealed = content && (await this.keys.seal(id, version, JSON.stringify(content)))
      try {
        await this.api.writePiece(id, { version, content: sealed })
      } catch (error) {
        if (!(error instanceof ApiRequestError && error.code === "piece_changed")) throw error
        await this.pull()
        if ((this.known.get(id)?.version ?? 0) < version) throw error
        continue
      }
      if (version > (this.known.get(id)?.version ?? 0)) this.known.set(id, { version, content })
      return
    }
  }

  private save(change: PendingChange): Promise<void> {
    this.pending.push(change)
    this.show()
    const saving = this.queue.then(async () => {
      try {
        await change.send()
      } finally {
        this.pending = this.pending.filter((other) => other !== change)
        this.show()
      }
    })
    this.queue = saving.catch(() => {})
    return saving
  }

  private saved() {
    const settings = { ...DEFAULT_SETTINGS }
    let gateway = null as LinkedGateway | null
    let wordCount = null as WordCount | null
    const words: Word[] = []
    const languages: Language[] = []
    const snippets: (Content & { kind: "snippet" })[] = []
    const examples: (Content & { kind: "example" })[] = []
    for (const { content } of this.known.values()) {
      // A newer app may have added kinds that this one doesn't know.
      if (content?.kind === "word") words.push(content)
      else if (content?.kind === "language") languages.push(content)
      else if (content?.kind === "snippet") snippets.push(content)
      else if (content?.kind === "example") examples.push(content)
      else if (content?.kind === "instructions") settings.cleanupInstructions = content.text
      else if (content?.kind === "prompt") settings[content.setting] = content.text
      else if (content?.kind === "gateway") gateway = content
      else if (content?.kind === "wordCount") wordCount = content
      else if (content?.kind === "choices") {
        const { kind, ...choices } = content
        Object.assign(settings, choices)
      }
    }
    // Two devices that each had room for one more may have added both.
    const kept = words.sort(byAge).slice(0, WORDS_MAX)
    settings.words = kept.map(({ word }) => word)
    settings.mishearings = kept.flatMap(({ word, heardAs = [] }) => heardAs.map((heard) => ({ word, heard })))
    settings.languages = languages.filter(isSpoken).map(({ code }) => code)
    settings.onlyLanguages = languages.some(({ use }) => use)
    return {
      settings,
      snippets: snippets.sort(byAge).slice(0, SNIPPETS_MAX),
      examples: examples.sort(byAge).map(({ recordingId }) => recordingId),
      gateway,
      wordCount,
    }
  }

  private show(): void {
    this.shown = this.pending.reduce((state, { apply }) => apply(state), this.saved() as State)
    for (const listener of this.listeners) listener()
  }
}

const isSpoken = ({ use, heard }: Language) => use ?? heard >= SURE_AFTER_TAKES
const byAge = (a: { addedAt: number }, b: { addedAt: number }) => a.addedAt - b.addedAt
/** Without a TextEncoder, which the Android app doesn't have. */
const utf8Length = (text: string) => encodeURI(text).replace(/%../g, "-").length
const wordName = (word: string) => `word|${word.toLowerCase()}`
const languageName = (code: string) => `language|${code}`
const exampleName = (recordingId: string) => `example|${recordingId}`
const snippetName = (phrase: string) => `snippet|${phrase.toLowerCase()}`
