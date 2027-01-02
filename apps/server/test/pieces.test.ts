import { expect, onTestFinished, test } from "bun:test"
import type { Settings } from "@sooth/protocol"
import { joinAudio, newTakeId, PAUSE, range, said, speak, TestServer } from "./harness"

const WAV_HEADER_BYTES = 44
const STEP_MS = 20

/** A word in each frame that isn't silent. Silence is 0. The times are in seconds. */
async function heardIn(wav: Blob) {
  const pcm = Buffer.from(await wav.arrayBuffer()).subarray(WAV_HEADER_BYTES)
  const heard: { word: number; start: number; end: number }[] = []
  for (let at = 0; at < pcm.length; at += STEP_MS * 32) {
    const [word, start, end] = [pcm.readInt16LE(at), at / 32_000, at / 32_000 + STEP_MS / 1_000]
    if (heard.at(-1)?.word === word) heard.at(-1)!.end = end
    else heard.push({ word, start, end })
  }
  return heard
}

/** ElevenLabs' model for whole recordings. */
class FakeScribe {
  readonly asked: { form: FormData; words: number[] }[] = []
  /** How many requests, from now on, go wrong. */
  failures = 0
  language = "swe"
  private readonly server = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const form = await req.formData()
      const heard = await heardIn(form.get("file") as File)
      this.asked.push({ form, words: heard.flatMap(({ word }) => word || []) })
      if (this.failures-- > 0) return Response.json({ detail: { message: "zebra1 went wrong" } }, { status: 500 })
      const words = heard.flatMap(({ word, start, end }) =>
        word
          ? [
              { text: said(word), start, end },
              { text: " ", start: end, end },
            ]
          : [],
      )
      return Response.json({ language_code: this.language, words })
    },
  })
  readonly url = `http://localhost:${this.server.port}/v1/speech-to-text`
  stop = () => void this.server.stop(true)
  get = (at: number, field: string) => this.asked[at]!.form.getAll(field)
}

async function setUp() {
  const scribe = new FakeScribe()
  const server = new TestServer({ providers: { elevenlabs: { piecesUrl: scribe.url } } }, { ELEVENLABS_API_KEY: "x" })
  onTestFinished(() => scribe.stop())
  const user = await server.createUser()
  const dictate = async (audio: Uint8Array, settings: Partial<Settings> = {}) => {
    const takeId = newTakeId()
    const take = await server.openTake(user.token, {
      takeId,
      settings: { transcriptionModel: "elevenlabs/scribe-v3", ...settings },
    })
    take.sendAudio(audio)
    take.send({ type: "finish", bytes: audio.length })
    await take.waitFor("saved")
    return take
  }
  return { scribe, server, dictate }
}

test("should hear a long take in pieces that overlap, without losing or repeating a word", async () => {
  const { scribe, dictate } = await setUp()
  // Someone who pauses after 30 seconds, and then never again.
  const audio = joinAudio(speak(...range(1, 300)), PAUSE, speak(...range(301, 1_200)))
  const take = await dictate(audio)
  const all = said(...range(1, 1_200))
  expect(take.find("result")).toMatchObject({ raw: all, languages: ["sv"] })
  expect(take.finals()).toBe(all)
  expect(take.find("partial")).toBeUndefined()
  // Without what it may have heard in the pause already, in case that was all.
  const asked = scribe.asked.map(({ words }) => words).filter((words) => words.at(-1) !== 300)
  const pieces = asked.toSorted((a, b) => a[0]! - b[0]!)
  expect(pieces.length).toBeGreaterThanOrEqual(3)
  expect(pieces[0]!.at(-1)).toBeGreaterThan(310)
  expect(pieces[1]![0]).toBeLessThan(300)
  for (const words of pieces) expect(words.length).toBeLessThanOrEqual(660)
})

test("should hear the rest again when a piece fails", async () => {
  const { scribe, server, dictate } = await setUp()
  scribe.failures = 1
  const take = await dictate(speak(...range(1, 20)))
  expect(take.find("result")!.raw).toBe(said(...range(1, 20)))
  expect(scribe.asked).toHaveLength(2)
  expect(JSON.stringify(server.logs)).toContain("piece_failed")
})

/** What is said so far, and then a pause. */
async function pauseAfter(...words: number[]) {
  const { scribe, server } = await setUp()
  const user = await server.createUser()
  const take = await server.openTake(user.token, {
    takeId: newTakeId(),
    settings: { transcriptionModel: "elevenlabs/scribe-v3" },
  })
  let sent = 0
  const send = (audio: Uint8Array) => {
    take.sendAudio(audio, sent)
    sent += audio.length
  }
  const finish = async () => {
    take.send({ type: "finish", bytes: sent })
    return take.waitFor("result")
  }
  send(joinAudio(speak(...words), PAUSE))
  await take.until(() => scribe.asked.length === 1)
  return { scribe, server, take, send, finish }
}

test("should have the text ready when someone pauses before they finish", async () => {
  const { scribe, server, take, send, finish } = await pauseAfter(...range(101, 120))
  await take.until(() => server.openRouter.requests.length === 1)
  expect(take.finals()).toBe("")
  // The tap on the button.
  send(joinAudio(PAUSE, speak(900).subarray(0, 2_560), PAUSE.subarray(0, 6_400)))
  const all = said(...range(101, 120))
  expect(await finish()).toMatchObject({ raw: all, text: all.toUpperCase() })
  expect(scribe.asked).toHaveLength(1)
  expect(server.openRouter.requests).toHaveLength(1)
})

test("should not lose or repeat what someone says after a pause", async () => {
  const { scribe, take, send, finish } = await pauseAfter(...range(101, 120))
  send(joinAudio(speak(...range(121, 130)), PAUSE))
  await take.until(() => scribe.asked.length === 2)
  send(speak(...range(131, 140)))
  const all = said(...range(101, 140))
  expect(await finish()).toMatchObject({ raw: all, text: all.toUpperCase() })
  expect(take.finals()).toBe(all)
})

test("should hear a word again that is as short as a tap, but comes earlier", async () => {
  const { scribe, take, send, finish } = await pauseAfter(...range(101, 120))
  await take.until(() => scribe.asked.length === 1)
  send(joinAudio(speak(900).subarray(0, 2_560), PAUSE))
  await finish()
  expect(scribe.asked).toHaveLength(2)
})

test("should use what it heard in a long pause at the end of a piece", async () => {
  const { scribe, send, finish } = await pauseAfter(...range(101, 400))
  for (let i = 0; i < 6; i++) send(PAUSE)
  expect((await finish()).raw).toBe(said(...range(101, 400)))
  expect(scribe.asked).toHaveLength(1)
})

test("should go on with a new piece after a long pause", async () => {
  const { send, take, finish } = await pauseAfter(...range(101, 400))
  for (let i = 0; i < 6; i++) send(PAUSE)
  send(speak(...range(401, 420)))
  expect((await finish()).raw).toBe(said(...range(101, 420)))
  expect(take.finals()).toBe(said(...range(101, 420)))
})

test("should hear it again when hearing it in the pause failed", async () => {
  const { scribe, server } = await setUp()
  scribe.failures = 1
  const user = await server.createUser()
  const settings = { transcriptionModel: "elevenlabs/scribe-v3" } as const
  const take = await server.openTake(user.token, { takeId: newTakeId(), settings })
  const audio = joinAudio(speak(...range(101, 120)), PAUSE)
  take.sendAudio(audio)
  await take.until(() => JSON.stringify(server.logs).includes("piece_failed"))
  take.send({ type: "finish", bytes: audio.length })
  expect((await take.waitFor("result")).raw).toBe(said(...range(101, 120)))
  expect(scribe.asked).toHaveLength(2)
})

test("should send only words that the model takes, and the languages that someone speaks", async () => {
  const { scribe, dictate } = await setUp()
  const words = ["Threa", "a [b]", "one two three four five six", "foo.bar()"]
  const take = await dictate(speak(...range(1, 20)), { words, languages: ["en", "sv", "ny"], onlyLanguages: true })
  expect(scribe.get(0, "keyterms")).toEqual(["Threa", "foo.bar()"])
  // It refuses a request that names Chichewa.
  expect(scribe.get(0, "language_code")).toEqual([])
  expect(take.find("result")!.languages).toEqual(["sv"])

  const both = await dictate(speak(...range(1, 20)), { languages: ["en", "sv"] })
  expect(scribe.get(1, "language_code")).toEqual(["sv"])
  expect(scribe.get(1, "secondary_language_codes")).toEqual(["en"])
  // It only repeats what it was told.
  expect(both.find("result")!.languages).toEqual([])
})

test("should not be sure of a language after a few words, or of one that isn't", async () => {
  const { scribe, dictate } = await setUp()
  expect((await dictate(speak(1, 2, 3))).find("result")!.languages).toEqual([])
  scribe.language = "unknown"
  expect((await dictate(speak(...range(1, 20)))).find("result")!.languages).toEqual([])
})

test("should say that nothing was said", async () => {
  const { server, scribe } = await setUp()
  const user = await server.createUser()
  const take = await server.openTake(user.token, {
    takeId: newTakeId(),
    settings: { transcriptionModel: "elevenlabs/scribe-v3" },
  })
  take.sendAudio(PAUSE)
  take.send({ type: "finish", bytes: PAUSE.length })
  expect((await take.waitFor("result")).raw).toBe("")
  expect(scribe.asked).toHaveLength(1)
})

/** The standard models of the others, each at the path with its name. */
class FakeModels {
  readonly asked: { path: string; params: URLSearchParams; told: any }[] = []
  /** What Soniox has: the files and transcriptions that weren't deleted. */
  readonly kept = new Map<string, File>()
  /** How long it says that it has had them. */
  ageMs = 0
  isDone = true
  private readonly server = Bun.serve({
    port: 0,
    routes: {
      "/deepgram": async (req) => {
        this.ask(req)
        const words = (await heardIn(await req.blob())).filter(({ word }) => word)
        const spoken = words.map(({ word, ...times }) => ({ punctuated_word: said(word), ...times }))
        const transcript = spoken.map(({ punctuated_word }) => punctuated_word).join(" ")
        return Response.json({
          results: { channels: [{ alternatives: [{ transcript, languages: ["sv"], words: spoken }] }] },
        })
      },
      "/assemblyai": async (req) => {
        const form = await req.formData()
        this.ask(req, JSON.parse(await (form.get("config") as File).text()))
        const heard = (await heardIn(form.get("audio") as File)).filter(({ word }) => word)
        const words = heard.map(({ word, start, end }, i) => ({
          text: said(word),
          // As it does for some.
          ...(i % 7 === 3 ? { start: null, end: null } : { start: start * 1_000, end: end * 1_000 }),
        }))
        return Response.json({ text: words.map(({ text }) => text).join(" "), words })
      },
      "/soniox/files": {
        GET: () => this.list("files"),
        POST: async (req) => this.keep("files", (await req.formData()).get("file") as File),
      },
      "/soniox/transcriptions": {
        GET: () => this.list("transcriptions"),
        POST: async (req) => {
          const told = (await req.json()) as { file_id: string }
          this.ask(req, told)
          return this.keep("transcriptions", this.kept.get(`files/${told.file_id}`)!)
        },
      },
      "/soniox/transcriptions/:id": {
        GET: () => Response.json({ status: this.isDone ? "completed" : "processing" }),
        DELETE: (req) =>
          new Response(null, {
            status: !this.isDone ? 409 : this.kept.delete(`transcriptions/${req.params.id}`) ? 204 : 404,
          }),
      },
      "/soniox/transcriptions/:id/transcript": async (req) => {
        const heard = await heardIn(this.kept.get(`transcriptions/${req.params.id}`)!)
        const tokens = heard.flatMap(({ word, start, end }) =>
          word ? [{ text: ` ${said(word)}`, start_ms: start * 1_000, end_ms: end * 1_000, language: "sv" }] : [],
        )
        return Response.json({ tokens })
      },
    },
    fetch: (req) => {
      const path = new URL(req.url).pathname.slice("/soniox/".length)
      return new Response(null, { status: req.method === "DELETE" && this.kept.delete(path) ? 204 : 404 })
    },
  })
  urlOf = (name: string) => `http://localhost:${this.server.port}/${name}`
  stop = () => void this.server.stop(true)

  private ask(req: Request, told?: unknown) {
    const { pathname: path, searchParams: params } = new URL(req.url)
    this.asked.push({ path, params, told })
  }
  private keep(kind: string, wav: File) {
    const id = crypto.randomUUID()
    this.kept.set(`${kind}/${id}`, wav)
    return Response.json({ id })
  }
  private list(kind: string) {
    const made = [...this.kept].filter(([path]) => path.startsWith(kind))
    return Response.json({
      [kind]: made.map(([path, { name }]) => ({
        id: path.slice(kind.length + 1),
        filename: name,
        created_at: new Date(Date.now() - this.ageMs),
      })),
    })
  }
}

async function setUpModels() {
  const models = new FakeModels()
  const names = ["deepgram", "assemblyai", "soniox"]
  const server = new TestServer(
    {
      providers: Object.fromEntries(names.map((name) => [name, { piecesUrl: models.urlOf(name) }])),
      timing: { leftPiecesMs: 50 },
    },
    { DEEPGRAM_API_KEY: "x", ASSEMBLYAI_API_KEY: "x", SONIOX_API_KEY: "x" },
  )
  onTestFinished(() => models.stop())
  const user = await server.createUser()
  const open = (settings: Partial<Settings>) => server.openTake(user.token, { takeId: newTakeId(), settings })
  return { models, open }
}

const wishes = { words: ["Threa"], languages: ["en", "sv", "yue"], onlyLanguages: true }
test.each([
  ["deepgram/nova-3-prerecorded", ["sv"]],
  ["assemblyai/universal-3.6-pro", []],
  ["soniox/stt-async-v6", ["sv"]],
] as const)("should hear a long take in pieces with %s", async (transcriptionModel, languages) => {
  const { models, open } = await setUpModels()
  const take = await open({ ...wishes, transcriptionModel })
  const audio = joinAudio(speak(...range(1, 400)), PAUSE, speak(...range(401, 800)))
  take.sendAudio(audio)
  take.send({ type: "finish", bytes: audio.length })
  await take.waitFor("saved")
  expect(take.find("result")!.raw).toBe(said(...range(1, 800)))
  expect(take.find("partial")).toBeUndefined()
  expect(models.asked.length).toBeGreaterThanOrEqual(2)
  const { params, told } = models.asked[0]!
  if (transcriptionModel.startsWith("deepgram")) {
    expect(params.getAll("language_hint")).toEqual(["sv", "zh-HK", "en"])
    expect(params.getAll("keyterm")).toEqual(["Threa"])
  } else if (transcriptionModel.startsWith("assemblyai")) {
    // With so much to hear, it would translate into one of them.
    expect(told).toEqual({ timestamps: true, keyterms_prompt: ["Threa"] })
  } else {
    expect(told).toMatchObject({ language_hints_strict: true, context: { terms: ["Threa"] } })
    while (models.kept.size) await Bun.sleep(10)
  }
  const more = await open({ transcriptionModel })
  more.sendAudio(speak(...range(1, 20)))
  more.send({ type: "finish", bytes: speak(...range(1, 20)).length })
  expect((await more.waitFor("result")).languages).toEqual([...languages])
})

test("should tell AssemblyAI the languages when there is too little to hear them by", async () => {
  const { models, open } = await setUpModels()
  const take = await open({ ...wishes, transcriptionModel: "assemblyai/universal-3.6-pro" })
  take.sendAudio(speak(...range(1, 20)))
  take.send({ type: "finish", bytes: speak(...range(1, 20)).length })
  await take.waitFor("result")
  expect(models.asked[0]!.told).toMatchObject({ language_codes: ["sv", "yue", "en"] })
})

test("should leave nothing at Soniox when someone cancels", async () => {
  const { models, open } = await setUpModels()
  models.isDone = false
  // Of whatever else uses the same key.
  models.kept.set("files/other", new File([], "other.wav"))
  const take = await open({ transcriptionModel: "soniox/stt-async-v6" })
  take.sendAudio(speak(...range(1, 20)))
  take.send({ type: "finish", bytes: speak(...range(1, 20)).length })
  while (models.kept.size < 3) await Bun.sleep(10)
  take.send({ type: "cancel" })
  while (models.kept.size > 2) await Bun.sleep(10)
  // What it is still working on can't be deleted yet.
  expect([...models.kept.keys()]).toEqual(["files/other", expect.stringMatching(/^transcriptions/)])
  models.isDone = true
  await Bun.sleep(150)
  expect(models.kept.size).toBe(2)
  models.ageMs = 6 * 60 * 1000
  while (models.kept.size > 1) await Bun.sleep(10)
  await Bun.sleep(150)
  expect([...models.kept.keys()]).toEqual(["files/other"])
})
