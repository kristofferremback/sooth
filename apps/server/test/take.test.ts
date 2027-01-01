import { expect, test } from "bun:test"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fromBase64, open, recordingAad } from "@sooth/crypto"
import type { RecordingPage, RecordingPayload } from "@sooth/protocol"
import { completion, joinAudio, newTakeId, PAUSE, range, said, speak, TestServer, type TestUser } from "./harness"

async function recordings(server: TestServer, user: TestUser) {
  const res = await server.request("GET", "/api/recordings", user.token)
  return ((await res.json()) as RecordingPage).recordings
}

/** What ffprobe-free decoding of the saved Opus gives, in milliseconds. */
async function opusDurationMs(opus: Uint8Array): Promise<number> {
  const args = ["-loglevel", "error", "-i", "pipe:0", "-f", "s16le", "-ar", "16000", "-ac", "1", "pipe:1"]
  const ffmpeg = Bun.spawn(["ffmpeg", ...args], { stdin: opus, stdout: "pipe", stderr: "ignore" })
  return (await new Response(ffmpeg.stdout).arrayBuffer()).byteLength / 32
}

test("should stream live words, then the result, then a recording only the recovery key opens", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const takeId = newTakeId()
  const context = { terms: ["getUserById"], before: "Hi zebra,", after: "", selected: "", app: "Mail" }
  const take = await server.openTake(user.token, { takeId, context })
  const audio = joinAudio(speak(1, 2, 3), PAUSE, speak(4, 5))

  take.sendAudio(audio)
  await take.until(() => take.messages.some((m) => m.type === "partial" && m.text === said(4, 5)))
  expect(take.finals()).toBe(said(1, 2, 3))
  take.send({ type: "finish", bytes: audio.length })
  await take.waitFor("saved")

  const raw = said(1, 2, 3, 4, 5)
  expect(take.messages[0]).toEqual({ type: "ready", received: 0, settled: "" })
  expect(take.finals()).toBe(raw)
  expect(take.messages.slice(-2)).toEqual([
    { type: "result", text: raw.toUpperCase(), raw, cleanup: "cleaned" },
    { type: "saved", recordingId: takeId },
  ])
  const { searchParams } = server.provider.urls[0]!
  expect(searchParams.getAll("keyterm")).toEqual(["Threa", "getUserById"])

  const [recording] = await recordings(server, user)
  // The words and the instructions are only in the sealed payload, as the server can read the rest.
  expect(recording as object).toEqual({
    id: takeId,
    number: 1,
    place: 1,
    createdAt: expect.any(Number),
    durationMs: 1200,
    transcriptionModel: "deepgram/nova-3",
    cleanupModel: "openai/gpt-6-luna",
    cleanupLevel: "full",
    audioBytes: expect.any(Number),
    payload: expect.any(String),
  })
  const { privateKey } = user.identity
  const sealedPayload = fromBase64(recording!.payload)
  const payload = await open(privateKey, sealedPayload, recordingAad(user.id, takeId, "payload"))
  expect(JSON.parse(new TextDecoder().decode(payload)) as RecordingPayload).toEqual({
    text: raw.toUpperCase(),
    raw,
    cleanup: "cleaned",
    words: ["Threa"],
    context,
  })
  const sealedAudio = await (await server.request("GET", `/api/recordings/${takeId}/audio`, user.token)).bytes()
  expect(sealedAudio.length).toBe(recording!.audioBytes)
  const opus = await open(privateKey, sealedAudio, recordingAad(user.id, takeId, "audio"))
  expect(new TextDecoder().decode(opus.subarray(0, 4))).toBe("OggS")
  expect(await opusDurationMs(opus)).toBeCloseTo(1200, -2)

  for (const file of ["sooth.db", "sooth.db-wal", join("blobs", server.blobs()[0]!)]) {
    const bytes = readFileSync(join(server.dir, file)).toString("latin1").toLowerCase()
    expect(bytes).not.toContain("zebra")
    expect(bytes).not.toContain("getuserbyid")
    expect(bytes).not.toContain("oggs")
  }
})

test("should leave no row and no blob when a take is cancelled at any point", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const audio = joinAudio(speak(1, 2, 3), PAUSE)

  const recording = await server.openTake(user.token, { takeId: newTakeId() })
  recording.sendAudio(audio)
  await recording.waitFor("final")
  recording.send({ type: "cancel" })
  await recording.waitForClose()

  const saving = await server.openTake(user.token, { takeId: newTakeId() })
  saving.sendAudio(audio)
  saving.send({ type: "finish", bytes: audio.length })
  await saving.waitFor("result")
  saving.send({ type: "cancel" })
  await saving.waitForClose()
  await Bun.sleep(300)

  expect(saving.find("saved")).toBeUndefined()
  expect(await recordings(server, user)).toEqual([])
  expect(server.blobs()).toEqual([])
  expect(server.provider.live.size).toBe(0)
})

test("should continue from the received offset when the connection drops", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const takeId = newTakeId()
  const audio = joinAudio(speak(...range(1, 5)), PAUSE, speak(...range(6, 12)))

  const first = await server.openTake(user.token, { takeId })
  first.sendAudio(audio.subarray(0, 50_000))
  await first.waitFor("final")
  first.drop()
  await first.waitForClose()

  const second = await server.openTake(user.token, { takeId })
  const ready = await second.waitFor("ready")
  expect(ready).toEqual({ type: "ready", received: 50_000, settled: said(...range(1, 5)) })
  // Starts 1000 bytes early: bytes the server already has are ignored.
  second.sendAudio(audio.subarray(49_000), 49_000)
  second.send({ type: "finish", bytes: audio.length })
  expect((await second.waitFor("result")).raw).toBe(said(...range(1, 12)))
  await second.waitFor("saved")
  expect(server.provider.urls.length).toBe(1)
})

test("should ask for everything again when the server lost the take", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const takeId = newTakeId()
  const audio = joinAudio(speak(1, 2, 3), PAUSE, speak(4))
  const first = await server.openTake(user.token, { takeId })
  first.sendAudio(audio.subarray(0, 32_000))
  await first.waitFor("final")
  await server.restart()
  await first.waitForClose()

  const second = await server.openTake(user.token, { takeId })
  expect(await second.waitFor("ready")).toEqual({ type: "ready", received: 0, settled: "" })
  second.sendAudio(audio)
  second.send({ type: "finish", bytes: audio.length })
  expect((await second.waitFor("result")).raw).toBe(said(1, 2, 3, 4))
  await second.waitFor("saved")
  expect(await recordings(server, user)).toHaveLength(1)
})

test("should repeat the result and saved when the client reconnects after them", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const takeId = newTakeId()
  const audio = speak(1, 2)
  const first = await server.openTake(user.token, { takeId })
  first.sendAudio(audio)
  first.send({ type: "finish", bytes: audio.length })
  await first.waitFor("saved")

  const second = await server.openTake(user.token, { takeId })
  await second.waitFor("saved")
  expect(second.messages.map((message) => message.type)).toEqual(["ready", "result", "saved"])
  expect(second.messages[0]).toMatchObject({ received: audio.length })
})

test("should finish and save a take when the client drops after finish", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const takeId = newTakeId()
  const audio = speak(1, 2)
  const take = await server.openTake(user.token, { takeId })
  await take.waitFor("ready")
  take.sendAudio(audio)
  take.send({ type: "finish", bytes: audio.length })
  take.drop()
  await take.until(() => server.blobs().length)
  expect(await recordings(server, user)).toHaveLength(1)
})

test("should end a take that is open but gets no more audio", async () => {
  const server = new TestServer({ timing: { idleMs: 100 } })
  const user = await server.createUser()
  const take = await server.openTake(user.token, { takeId: newTakeId() })
  for (const word of range(1, 5)) {
    take.sendAudio(speak(word), (word - 1) * speak(word).length)
    await Bun.sleep(40)
  }
  expect(server.provider.live.size).toBe(1)
  await take.waitForClose()
  await take.until(() => server.provider.live.size === 0)
})

test("should forget a take when nobody resumes it in time", async () => {
  const server = new TestServer({ timing: { idleMs: 30 } })
  const user = await server.createUser()
  const takeId = newTakeId()
  const first = await server.openTake(user.token, { takeId })
  first.sendAudio(speak(1, 2))
  await first.waitFor("partial")
  first.drop()
  await first.until(() => server.provider.live.size === 0)
  const second = await server.openTake(user.token, { takeId })
  expect((await second.waitFor("ready")).received).toBe(0)
})

test("should hand the take to the newest connection when two use it", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const takeId = newTakeId()
  const first = await server.openTake(user.token, { takeId })
  await first.waitFor("ready")
  const second = await server.openTake(user.token, { takeId })
  await second.waitFor("ready")
  expect((await first.waitFor("error")).code).toBe("superseded")
  await first.waitForClose()
  second.sendAudio(speak(1))
  second.send({ type: "finish", bytes: 3200 })
  expect((await second.waitFor("result")).raw).toBe(said(1))
})

const SENTENCES = [range(1, 8), range(9, 12), range(13, 25), range(26, 30)]

test("should neither lose nor repeat words when the provider session rotates", async () => {
  const server = new TestServer({ timing: { rotateMs: 0 } })
  const user = await server.createUser()
  const take = await server.openTake(user.token, { takeId: newTakeId() })
  let offset = 0
  for (const words of SENTENCES) {
    // The next words are already on their way when the final that triggers the rotation arrives.
    const audio = joinAudio(PAUSE, speak(...words))
    take.sendAudio(audio, offset)
    offset += audio.length
    await take.until(() => take.messages.some((m) => m.type === "partial" && m.text.endsWith(said(words.at(-1)!))))
  }
  take.send({ type: "finish", bytes: offset })
  expect((await take.waitFor("result")).raw).toBe(said(...range(1, 30)))
  expect(take.finals()).toBe(said(...range(1, 30)))
  expect(server.provider.urls.length).toBeGreaterThan(2)
})

test("should rotate without losing words when a whole recording is replayed at once", async () => {
  const server = new TestServer({ timing: { rotateMs: 0 }, providers: { deepgram: { maxSpeed: 10 } } })
  const user = await server.createUser()
  const audio = joinAudio(...SENTENCES.flatMap((words) => [speak(...words), PAUSE]))
  const take = await server.openTake(user.token, { takeId: newTakeId() })
  take.sendAudio(audio)
  take.send({ type: "finish", bytes: audio.length })
  expect((await take.waitFor("result")).raw).toBe(said(...range(1, 30)))
  expect(server.provider.urls.length).toBeGreaterThan(2)
})

test("should resend from the end of the last final when the provider fails", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const audio = joinAudio(speak(1, 2, 3), PAUSE, speak(4, 5, 6), speak(7, 8))
  const take = await server.openTake(user.token, { takeId: newTakeId() })
  const beforeCrash = speak(...range(1, 13)).length
  take.sendAudio(audio.subarray(0, beforeCrash))
  await take.until(() => take.messages.some((m) => m.type === "partial" && m.text === said(4, 5, 6)))
  server.provider.crash()
  take.sendAudio(audio.subarray(beforeCrash), beforeCrash)
  take.send({ type: "finish", bytes: audio.length })
  expect((await take.waitFor("result")).raw).toBe(said(...range(1, 8)))
  expect(server.provider.urls.length).toBe(2)
})

test.each([
  ["fails", {}],
  ["rotates", { rotateMs: 0 }],
])("should neither lose nor repeat words when a provider that lags behind %s", async (_, timing) => {
  const server = new TestServer({ timing, providers: { deepgram: { maxSpeed: 10 } } })
  const user = await server.createUser()
  server.provider.lagMs = 150
  const audio = joinAudio(...SENTENCES.flatMap((words) => [speak(...words), PAUSE]))
  const take = await server.openTake(user.token, { takeId: newTakeId() })
  take.sendAudio(audio)
  await take.waitFor("final")
  if (!("rotateMs" in timing)) server.provider.crash()
  take.send({ type: "finish", bytes: audio.length })
  expect((await take.waitFor("result")).raw).toBe(said(...range(1, 30)))
  expect(server.provider.urls.length).toBeGreaterThan(1)
})

test("should rather repeat words than lose them when a final doesn't say what it covers", async () => {
  const server = new TestServer({ providers: { deepgram: { maxSpeed: 4 } } })
  const user = await server.createUser()
  Object.assign(server.provider, { lagMs: 300, timestamps: false })
  const audio = joinAudio(speak(...range(1, 50)), PAUSE, speak(...range(51, 80)))
  const take = await server.openTake(user.token, { takeId: newTakeId() })
  take.sendAudio(audio)
  await take.waitFor("final")
  const heard = server.provider.chunks
  server.provider.crash()
  take.send({ type: "finish", bytes: audio.length })
  const { raw } = await take.waitFor("result")
  expect(raw).toEndWith(said(...range(51, 80)))
  for (const word of range(1, 80)) expect(raw.split(" ")).toContain(`zebra${word}`)
  // It didn't start from the beginning either.
  expect(server.provider.chunks - heard).toBeLessThan(audio.length / 3200)
  // Nor did it wait for an answer from the provider that had gone.
  expect(JSON.stringify(server.logs)).not.toContain("flush_timeout")
  // It goes no faster than the provider, and that takes three of the usual five seconds.
}, 15_000)

test("should ask again when the provider never confirms the last words", async () => {
  const server = new TestServer({ timing: { flushWaitMs: 30 } })
  const user = await server.createUser()
  server.provider.stalls = 1
  const audio = joinAudio(speak(1, 2), PAUSE, speak(3))
  const take = await server.openTake(user.token, { takeId: newTakeId() })
  take.sendAudio(audio)
  take.send({ type: "finish", bytes: audio.length })
  expect((await take.waitFor("result")).raw).toBe(said(1, 2, 3))
  expect(server.provider.urls.length).toBe(2)
})

test("should report transcription_unavailable when the provider keeps stalling", async () => {
  const server = new TestServer({ timing: { flushWaitMs: 30 } })
  const user = await server.createUser()
  server.provider.stalls = Infinity
  const audio = joinAudio(speak(1, 2), PAUSE, speak(3))
  const take = await server.openTake(user.token, { takeId: newTakeId() })
  take.sendAudio(audio)
  take.send({ type: "finish", bytes: audio.length })
  expect((await take.waitFor("error")).code).toBe("transcription_unavailable")
  expect(take.find("result")).toBeUndefined()
})

test("should say that it is alive while nothing else happens", async () => {
  const server = new TestServer({ timing: { aliveMs: 20 } })
  const user = await server.createUser()
  const take = await server.openTake(user.token, { takeId: newTakeId() })
  await take.until(() => take.messages.filter(({ type }) => type === "alive").length >= 3)
  take.send({ type: "cancel" })
  await take.waitForClose()
})

test("should not use up its attempts when the provider hangs up on a client that is away", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const takeId = newTakeId()
  const audio = joinAudio(speak(1, 2, 3), PAUSE, speak(4))
  const first = await server.openTake(user.token, { takeId })
  first.sendAudio(audio.subarray(0, 32_000))
  await first.waitFor("final")
  first.drop()
  server.provider.crash()
  await Bun.sleep(60)
  expect(server.provider.urls.length).toBe(1)
  const second = await server.openTake(user.token, { takeId })
  const { received } = await second.waitFor("ready")
  second.sendAudio(audio.subarray(received), received)
  second.send({ type: "finish", bytes: audio.length })
  expect((await second.waitFor("result")).raw).toBe(said(1, 2, 3, 4))
})

test("should report transcription_unavailable when the provider can't be reopened", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  server.provider.refuse = true
  const take = await server.openTake(user.token, { takeId: newTakeId() })
  take.sendAudio(speak(1, 2))
  take.send({ type: "finish", bytes: 6400 })
  expect((await take.waitFor("error")).code).toBe("transcription_unavailable")
  expect(server.provider.urls.length).toBe(4)
})

test("should feed a backlog no faster than the provider accepts", async () => {
  const server = new TestServer({ providers: { deepgram: { maxSpeed: 4 } } })
  const user = await server.createUser()
  const audio = speak(...range(1, 24))
  const take = await server.openTake(user.token, { takeId: newTakeId() })
  const startedAt = performance.now()
  take.sendAudio(audio)
  take.send({ type: "finish", bytes: audio.length })
  expect((await take.waitFor("result")).raw).toBe(said(...range(1, 24)))
  // 2400 ms at 4x is 600 ms, of which 200 ms may go ahead.
  expect(performance.now() - startedAt).toBeGreaterThan(350)
})

test("should deliver the raw transcript when cleanup fails", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  server.openRouter.answer = () => new Response("zebra1 exploded", { status: 500 })
  const take = await server.openTake(user.token, { takeId: newTakeId() })
  take.sendAudio(speak(1, 2))
  take.send({ type: "finish", bytes: 6400 })
  const raw = said(1, 2)
  expect(await take.waitFor("result")).toEqual({ type: "result", text: raw, raw, cleanup: "failed" })
  await take.waitFor("saved")
})

test("should report save_failed and save on the next connection when storage was down", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const takeId = newTakeId()
  writeFileSync(join(server.blobDir, user.id), "in the way")
  const first = await server.openTake(user.token, { takeId })
  first.sendAudio(speak(1))
  first.send({ type: "finish", bytes: 3200 })
  expect((await first.waitFor("error")).code).toBe("save_failed")
  expect(first.find("result")).toBeDefined()
  await first.waitForClose()
  expect(await recordings(server, user)).toEqual([])

  rmSync(join(server.blobDir, user.id))
  const second = await server.openTake(user.token, { takeId })
  await second.waitFor("saved")
  expect(await recordings(server, user)).toHaveLength(1)
  expect(server.provider.urls.length).toBe(1)
})

test("should answer a silent take with an empty result and store nothing", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const take = await server.openTake(user.token, { takeId: newTakeId() })
  take.sendAudio(PAUSE)
  take.send({ type: "finish", bytes: PAUSE.length })
  expect(await take.waitFor("result")).toMatchObject({ text: "", raw: "" })
  await take.waitForClose()
  expect(take.find("saved")).toBeUndefined()
  expect(await recordings(server, user)).toEqual([])
})

test("should use the settings that came with the take and store nothing when save is false", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const settings = { cleanupModel: "anthropic/claude-haiku-5.5", cleanupLevel: "light" } as const
  const take = await server.openTake(user.token, { takeId: newTakeId(), save: false, settings })
  take.sendAudio(speak(1))
  take.send({ type: "finish", bytes: 3200 })
  await take.waitFor("result")
  await take.waitForClose()
  expect(server.openRouter.requests[0]!.model).toBe("anthropic/claude-haiku-5.5")
  expect(server.openRouter.requests[0]!.system).toContain("You lightly clean up")
  expect(await recordings(server, user)).toEqual([])
  expect(server.blobs()).toEqual([])
})

test("should refuse audio with a gap, a fourth live take and an invalid message", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const gap = await server.openTake(user.token, { takeId: newTakeId() })
  gap.sendAudio(speak(1), 100)
  expect((await gap.waitFor("error")).code).toBe("audio_gap")

  for (let i = 0; i < 2; i++) await (await server.openTake(user.token, { takeId: newTakeId() })).waitFor("ready")
  const fourth = await server.openTake(user.token, { takeId: newTakeId() })
  expect((await fourth.waitFor("error")).code).toBe("too_many_takes")

  const invalid = await server.openTake(user.token)
  invalid.sendRaw(`{"type":"start","takeId":"zebra"}`)
  expect((await invalid.waitFor("error")).code).toBe("bad_message")
})

test("should save finished takes and hand over recording ones when the server stops", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  server.openRouter.answer = async ({ transcript }) => {
    await Bun.sleep(100)
    return completion(transcript)
  }
  const recording = await server.openTake(user.token, { takeId: newTakeId() })
  recording.sendAudio(speak(1))
  await recording.waitFor("partial")
  const finished = await server.openTake(user.token, { takeId: newTakeId() })
  finished.sendAudio(speak(2))
  finished.send({ type: "finish", bytes: 3200 })
  await finished.waitFor("final")
  await server.restart()
  await finished.waitFor("saved")
  expect(recording.find("error")).toBeUndefined()
  expect(recording.closedWith).not.toBeNull()
  expect(await recordings(server, user)).toHaveLength(1)
})
