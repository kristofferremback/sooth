import { afterEach, expect, test } from "bun:test"
import type { ServerWebSocket } from "bun"
import type { TranscriptionModel } from "@sooth/protocol"
import { DEFAULT_TIMING, type Timing } from "../src/timing"
import type { Use } from "../src/usage"
import { createTranscription, PROVIDERS, type ProviderName } from "../src/transcription"
import type { SpokenLanguages } from "../src/transcription/session"

/** A provider that records what it gets and says what the test tells it to. */
class ScriptedProvider {
  url!: URL
  headers!: Headers
  readonly received: (string | Buffer)[] = []
  private socket!: ServerWebSocket<unknown>
  private readonly server = Bun.serve({
    port: 0,
    fetch: (req, server) => {
      this.url = new URL(req.url)
      this.headers = req.headers
      server.upgrade(req, { data: undefined })
    },
    websocket: {
      open: (ws) => void (this.socket = ws),
      message: (_ws, data) => void this.received.push(data),
    },
  })
  readonly endpoint = `ws://localhost:${this.server.port}/listen`
  say(...messages: object[]): void {
    for (const message of messages) this.socket.send(JSON.stringify(message))
  }
  hangUp(code: number): void {
    this.socket.close(code)
  }
  stop(): void {
    void this.server.stop(true)
  }
}

const providers: ScriptedProvider[] = []
afterEach(() => providers.splice(0).forEach((provider) => provider.stop()))

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out")
    await Bun.sleep(2)
  }
}

async function connect(
  name: ProviderName,
  model: TranscriptionModel,
  terms: string[] = [],
  timing: Partial<Timing> = {},
  tellVoicesApart = false,
  languages: SpokenLanguages = { codes: [], only: false },
) {
  const provider = new ScriptedProvider()
  providers.push(provider)
  const events: unknown[] = []
  const logs: unknown[] = []
  const used: Use[] = []
  const overrides = { [name]: { url: provider.endpoint } }
  const find = createTranscription({ [name]: "key" }, overrides, { ...DEFAULT_TIMING, ...timing }, (...entry) => logs.push(entry))
  const session = find(model, { terms, languages, tellVoicesApart, meter: (use) => used.push(use) })!.connect({
    opened: () => events.push("opened"),
    partial: (...heard) => events.push(["partial", ...heard.filter((part) => part !== undefined)]),
    final: (text, endMs, words, language) =>
      events.push(["final", text, endMs, ...(words ? [words] : []), ...(language ? [language] : [])]),
    sameVoice: (...voices) => events.push(["sameVoice", ...voices]),
    expected: (text) => events.push(["expected", text]),
    failed: () => events.push("failed"),
    ended: () => events.push("ended"),
  })
  await until(() => events.length > 0)
  return { provider, session, events, logs, used }
}

const AUDIO = new Uint8Array(3200).fill(7)
const TERMS = ["Threa", "threa", "x".repeat(51), ...Array.from({ length: 150 }, (_, i) => `term number ${i}`)]

test("should speak ElevenLabs' protocol", async () => {
  const { provider, session, events } = await connect("elevenlabs", "elevenlabs/scribe-v3-live", TERMS)
  expect(provider.url.searchParams.get("model_id")).toBe("scribe_v3_live")
  expect(provider.headers.get("xi-api-key")).toBe("key")
  const keyterms = provider.url.searchParams.getAll("keyterms")
  expect(keyterms.slice(0, 2)).toEqual(["Threa", "term number 0"])
  expect(keyterms.join("").length).toBeLessThanOrEqual(1000)
  expect(keyterms.join("").length).toBeGreaterThan(950)

  session.push(AUDIO)
  session.flush()
  await until(() => provider.received.length === 5)
  const chunks = provider.received.map((data) => JSON.parse(data as string))
  expect(Buffer.from(chunks[0].audio_base_64, "base64")).toEqual(Buffer.from(AUDIO))
  expect(chunks.map((chunk) => chunk.commit)).toEqual([false, true, true, true, true])
  const empty = { message_type: "committed_transcript", text: "" }
  provider.say({ message_type: "partial_transcript", text: "hel" }, empty, empty)
  // The real one sends every commit twice when it is asked for timestamps.
  provider.say({ message_type: "committed_transcript", text: "hello you" })
  // They are mostly within the 100 ms of audio. What isn't is made up.
  const words = [
    { text: "hello", start: 0.01, end: 0.05 },
    { text: " ", start: 0.05, end: 0.06 },
    { text: "you", start: 0.06, end: 0.12 },
  ]
  provider.say({ message_type: "committed_transcript_with_timestamps", text: "hello you", words })
  provider.say({ message_type: "committed_transcript", text: "ok" })
  provider.say({ message_type: "committed_transcript_with_timestamps", text: "ok", words: null })
  provider.say(empty, empty, empty, empty)
  await until(() => events.includes("ended"))
  expect(provider.url.searchParams.get("include_timestamps")).toBe("true")
  expect(events).toEqual([
    "opened",
    ["partial", "hel"],
    ["partial", "hello you"],
    ["final", "hello you", 120],
    ["partial", "ok"],
    ["final", "ok", undefined],
    ["partial", ""],
    "ended",
  ])
})

test("should ask ElevenLabs who says what", async () => {
  const { provider, session, events } = await connect("elevenlabs", "elevenlabs/scribe-v3-live", [], {}, true)
  expect(provider.url.searchParams.get("diarize")).toBe("true")
  expect(provider.url.searchParams.has("include_timestamps")).toBe(false)
  session.push(new Uint8Array(32_000))
  session.flush()
  provider.say({ message_type: "partial_transcript", text: "Hi.", words: [{ text: "Hi.", start: null, end: null, type: "word" }] })
  provider.say({ message_type: "committed_transcript", text: "Hi. Yes?", segment_index: 0 })
  // Voices take a while.
  provider.say({ message_type: "committed_transcript", text: "", segment_index: 1 })
  const words = [
    { text: "Hi.", start: 0.1, end: 0.3, type: "word", speaker_id: "speaker_0" },
    { text: " ", start: 0.3, end: 0.5, type: "spacing", speaker_id: "speaker_0" },
    { text: "Yes?", start: 0.5, end: 0.7, type: "word", speaker_id: null },
  ]
  provider.say({ message_type: "diarized_transcript", text: "Hi. Yes?", segment_index: 0, words })
  provider.say({ message_type: "speakers_merged", from_speaker_id: "speaker_1", to_speaker_id: "speaker_0" })
  for (let i = 1; i <= 3; i++) {
    if (i > 1) provider.say({ message_type: "committed_transcript", text: "", segment_index: i })
    provider.say({ message_type: "diarized_transcript", text: "", segment_index: i, words: [] })
  }
  await until(() => events.includes("ended"))
  expect(events).toEqual([
    "opened",
    ["partial", "Hi.", [{ text: "Hi." }]],
    [
      "final",
      "Hi. Yes?",
      700,
      [
        { text: "Hi.", startMs: 100, endMs: 300, voice: "speaker_0" },
        { text: " Yes?", startMs: 500, endMs: 700 },
      ],
    ],
    ["sameVoice", "speaker_1", "speaker_0"],
    ["partial", ""],
    "ended",
  ])
})

test("should leave out what ElevenLabs makes up in the silence after the audio, and still end on time", async () => {
  const { provider, session, events } = await connect("elevenlabs", "elevenlabs/scribe-v3-live")
  // 200 ms.
  session.push(AUDIO)
  session.push(AUDIO)
  session.flush()
  const commit = (text: string, words: object[]) => [
    { message_type: "committed_transcript", text },
    { message_type: "committed_transcript_with_timestamps", text, words },
  ]
  const heard = [
    { text: "bra", start: 0.02, end: 0.04 },
    { text: " ", start: 0.04, end: 0.05 },
    { text: "ju.", start: 0.05, end: 0.15 },
  ]
  const madeUp = { text: "Där.", start: 0.19, end: 0.5 }
  const tooShort = { text: "Nej.", start: 0.05, end: 0.07 }
  // Audio that was sent all at once can have pauses in it.
  provider.say(...commit("", []), ...commit("", []))
  provider.say(...commit("bra ju. Där.", [...heard, { text: " ", start: 0.15, end: 0.19 }, madeUp]))
  provider.say(...commit("Nej.", [tooShort]), ...commit("Okej.", []))
  provider.say({ message_type: "partial_transcript", text: "Ja." }, ...commit("", []))
  await until(() => events.includes("ended"))
  expect(events).toEqual([
    "opened",
    ["partial", "bra ju. Där."],
    ["final", "bra ju.", 190],
    ["partial", "Nej."],
    ["partial", ""],
    ["partial", "Okej."],
    ["partial", ""],
    ["partial", "Ja."],
    ["partial", ""],
    "ended",
  ])
})

test.each([
  "error",
  "auth_error",
  "quota_exceeded",
  "rate_limited",
  "resource_exhausted",
  "queue_overflow",
  "session_time_limit_exceeded",
  "invalid_request",
  "chunk_size_exceeded",
  "transcriber_error",
  "input_error",
  "unaccepted_terms",
])("should fail once, without logging the message, when ElevenLabs sends %s", async (type) => {
  const { provider, events, logs } = await connect("elevenlabs", "elevenlabs/scribe-v3-live")
  provider.say({ message_type: type, error: "bad term: Threa" })
  provider.hangUp(1008)
  await until(() => events.includes("failed"))
  await Bun.sleep(5)
  expect(events).toEqual(["opened", "failed"])
  expect(JSON.stringify(logs)).toContain(`"${type}"`)
  expect(JSON.stringify(logs)).not.toContain("Threa")
})

test("should speak Deepgram's protocol", async () => {
  const { provider, session, events } = await connect("deepgram", "deepgram/nova-3", TERMS)
  expect(provider.url.searchParams.get("model")).toBe("nova-3")
  expect(provider.url.searchParams.get("punctuate")).toBe("true")
  expect(provider.url.searchParams.get("mip_opt_out")).toBe("true")
  expect(provider.headers.get("authorization")).toBe("Token key")
  const keyterms = provider.url.searchParams.getAll("keyterm")
  expect(keyterms.join("").length).toBeLessThanOrEqual(1000)
  expect(keyterms.length).toBeLessThanOrEqual(100)

  session.push(AUDIO)
  session.flush()
  await until(() => provider.received.length === 2)
  expect(provider.received).toEqual([Buffer.from(AUDIO), `{"type":"CloseStream"}`])
  const results = (transcript: string, is_final: boolean) => ({
    type: "Results",
    is_final,
    start: 3.5,
    duration: 1.25,
    channel: { alternatives: [{ transcript }] },
  })
  provider.say(results("hel", false), results("hello", true), results("", true), { type: "Metadata" })
  await until(() => events.includes("ended"))
  expect(events).toEqual(["opened", ["partial", "hel"], ["final", "hello", 4750], ["final", "", 4750], "ended"])
})

test("should speak AssemblyAI's protocol", async () => {
  const { provider, session, events } = await connect("assemblyai", "assemblyai/stt-3.7-realtime", TERMS)
  expect(provider.url.searchParams.get("speech_model")).toBe("assemblyai-stt-3-7-realtime")
  expect(provider.headers.get("authorization")).toBe("key")
  expect(JSON.parse(provider.url.searchParams.get("keyterms_prompt")!)).toHaveLength(100)

  session.push(AUDIO)
  session.flush()
  await until(() => provider.received.length === 2)
  expect(provider.received).toEqual([Buffer.from(AUDIO), `{"type":"Terminate"}`])
  provider.say(
    { type: "Turn", transcript: "hel", end_of_turn: false },
    { type: "Turn", transcript: "hello", end_of_turn: true, words: [{ start: 100, end: 420 }] },
  )
  await until(() => events.length === 3)
  // Longer than the silence that used to be taken for the end.
  await Bun.sleep(400)
  provider.say(
    { type: "Turn", transcript: "you", end_of_turn: true, words: [{ start: 900, end: 1100 }] },
    { type: "Termination" },
  )
  await until(() => events.includes("ended"))
  expect(events).toEqual(["opened", ["partial", "hel"], ["final", "hello", 420], ["final", "you", 1100], "ended"])
})

test("should speak Soniox's protocol", async () => {
  const { provider, session, events } = await connect("soniox", "soniox/stt-rt-v6", ["Threa"])
  session.push(AUDIO)
  session.flush()
  await until(() => provider.received.length === 3)
  expect(JSON.parse(provider.received[0] as string)).toMatchObject({
    model: "stt-rt-v6",
    audio_format: "pcm_s16le",
    context: { terms: ["Threa"] },
  })
  expect(provider.received.slice(1)).toEqual([Buffer.from(AUDIO), ""])
  provider.say(
    { tokens: [{ text: "hel", is_final: false }] },
    {
      tokens: [
        { text: "hel", is_final: true, end_ms: 300 },
        { text: "lo", is_final: true, end_ms: 480 },
        { text: "<end>", is_final: true },
        { text: " y", is_final: false, end_ms: 700 },
      ],
    },
    { tokens: [{ text: " you", is_final: true, end_ms: 780 }], finished: true },
  )
  await until(() => events.includes("ended"))
  expect(events).toEqual([
    "opened",
    ["partial", "hel"],
    ["final", "hello", 480],
    ["partial", "y"],
    ["final", "you", 780],
    "ended",
  ])
})

test("should ask Soniox who says what, in words", async () => {
  const { provider, session, events } = await connect("soniox", "soniox/stt-rt-v6", [], {}, true)
  session.flush()
  await until(() => provider.received.length === 2)
  expect(JSON.parse(provider.received[0] as string)).toMatchObject({ enable_speaker_diarization: true })
  const token = (text: string, start_ms: number, speaker: string) => ({
    text,
    is_final: true,
    start_ms,
    end_ms: start_ms + 60,
    speaker,
  })
  provider.say({ tokens: [token("Hel", 0, "1"), token("lo", 60, "1"), token(" you", 200, "1"), token("Yes", 400, "2")], finished: true })
  await until(() => events.includes("ended"))
  const words = [
    { text: "Hello", startMs: 0, endMs: 120, voice: "1" },
    { text: " you", startMs: 200, endMs: 260, voice: "1" },
    { text: "Yes", startMs: 400, endMs: 460, voice: "2" },
  ]
  expect(events).toEqual(["opened", ["final", "Hello youYes", 460, words], "ended"])
})

const LEARNED = { codes: ["en", "sq", "sv"], only: false }
const CHOSEN = { ...LEARNED, only: true }

test("should tell every provider what someone speaks, English last, and report which one it was", async () => {
  const opened = async (...[name, model]: Parameters<typeof connect>) => {
    const { provider, session, events } = await connect(name, model, [], {}, false, CHOSEN)
    session.flush()
    await until(() => provider.received.length > 0)
    return { provider, events, asked: provider.url.searchParams }
  }
  const all = await Promise.all([
    opened("elevenlabs", "elevenlabs/scribe-v3-live"),
    opened("deepgram", "deepgram/nova-3"),
    opened("assemblyai", "assemblyai/stt-3.7-realtime"),
    opened("soniox", "soniox/stt-rt-v6"),
  ])
  const [scribe, nova, assembly, soniox] = all
  // Only Soniox understands Albanian.
  expect([scribe.asked.get("language_code"), ...scribe.asked.getAll("secondary_languages")]).toEqual(["sv", "en"])
  expect(nova.asked.getAll("language_hint")).toEqual(["sv", "en"])
  expect(JSON.parse(assembly.asked.get("language_codes")!)).toEqual(["sv", "en"])
  const hints = { language_hints: ["sq", "sv", "en"], language_hints_strict: true }
  expect(JSON.parse(soniox.provider.received[0] as string)).toMatchObject(hints)

  const text = "Hej hej"
  const words = [{ text, start: 0, end: 0 }]
  scribe.provider.say({ message_type: "committed_transcript_with_timestamps", text, words: null, language_code: "swe" })
  nova.provider.say({ type: "Results", is_final: true, channel: { alternatives: [{ transcript: text, languages: ["sv", "en"] }] } })
  assembly.provider.say({ type: "Turn", transcript: text, end_of_turn: true, words, language_code: "sv" })
  const tokens = ["sv", "en", "sv"].map((language, i) => ({ text: text.slice(i * 3, i * 3 + 3), is_final: true, end_ms: 0, language }))
  soniox.provider.say({ tokens, finished: true })
  await until(() => all.every(({ events }) => events.flat().includes("final")))
  expect(all.map(({ events }) => (events.find((event) => Array.isArray(event) && event[0] === "final") as unknown[]).at(-1))).toEqual(
    ["swe", "sv", "sv", "sv"],
  )
})

test("should still hear another language when those that are known were only learned", async () => {
  const one = await connect("elevenlabs", "elevenlabs/scribe-v3-live", [], {}, false, { codes: ["sv"], only: false })
  expect(one.provider.url.searchParams.has("language_code")).toBe(false)
  const chosen = await connect("elevenlabs", "elevenlabs/scribe-v3-live", [], {}, false, { codes: ["sv"], only: true })
  expect(chosen.provider.url.searchParams.get("language_code")).toBe("sv")
  const soniox = await connect("soniox", "soniox/stt-rt-v6", [], {}, false, LEARNED)
  await until(() => soniox.provider.received.length > 0)
  expect(JSON.parse(soniox.provider.received[0] as string)).toMatchObject({ language_hints_strict: false })
})

test.each([
  ["deepgram", "deepgram/nova-3", { type: "Error", message: "x" }],
  ["assemblyai", "assemblyai/stt-3.7-realtime", { type: "Error", error_code: 3005 }],
  ["soniox", "soniox/stt-rt-v6", { error_code: 503, error_type: "unavailable" }],
] as const)("should fail when %s reports an error", async (name, model, message) => {
  const { provider, events } = await connect(name, model)
  provider.say(message)
  await until(() => events.includes("failed"))
  expect(events).toEqual(["opened", "failed"])
})

test("should fail when a provider hangs up, even while flushing", async () => {
  const { provider, session, events } = await connect("deepgram", "deepgram/nova-3")
  session.flush()
  provider.hangUp(1011)
  await until(() => events.includes("failed"))
  expect(events).toEqual(["opened", "failed"])
})

test("should fail when a provider never confirms the end", async () => {
  const { session, events } = await connect("assemblyai", "assemblyai/stt-3.7-realtime", [], { flushWaitMs: 20 })
  session.flush()
  await until(() => events.includes("failed"))
  expect(events).toEqual(["opened", "failed"])
})

test("should send each provider audio no faster than its limit", () => {
  const speeds = Object.fromEntries(Object.entries(PROVIDERS).map(([name, { maxSpeed }]) => [name, maxSpeed]))
  expect(speeds).toEqual({ elevenlabs: 4, deepgram: 1.2, assemblyai: 1.25, soniox: 1.1 })
})
