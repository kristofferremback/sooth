import { expect, onTestFinished, test } from "bun:test"
import { readdirSync, statSync, utimesSync } from "node:fs"
import { join } from "node:path"
import { createRecoveryKey, identityFromRecoveryKey, open, recordingAad, toBase64 } from "@sooth/crypto"
import { gatewayLink, readGatewayLink, toPem, type ClientMessage, type Gateway, type Prompts } from "@sooth/protocol"
import { unpackRecording } from "@sooth/protocol/sealed-recording"
import { BRIEF_PROMPTS, FULL_PROMPTS } from "@sooth/server/cleanup-prompts"
import { completion, joinAudio, newTakeId, PAUSE, range, said, TestTake } from "../../server/test/test-server"
import { checkSpeech, checkText, listModels, tuneText } from "../src/probe"
import { readAddress } from "../src/setup"
import { FakeModels, talk, TestGateway } from "./test-gateway"

function newGateway(...options: ConstructorParameters<typeof TestGateway>): TestGateway {
  const gateway = new TestGateway(...options)
  onTestFinished(async () => {
    await gateway.close()
    expect(JSON.stringify(gateway.logs)).not.toMatch(/zebra|Threa|user_/i)
  })
  return gateway
}

function ask(
  gateway: Gateway,
  method: string,
  path: string,
  body?: object,
  secret = gateway.secret,
): Promise<Response> {
  return fetch(gateway.url + path, {
    method,
    headers: { authorization: `Bearer ${secret}` },
    body: body && JSON.stringify(body),
    tls: gateway.certificate ? { ca: toPem(gateway.certificate) } : undefined,
  })
}

async function openTake(gateway: Gateway, start: object = {}, takeId = newTakeId()): Promise<TestTake> {
  const options = {
    headers: { authorization: `Bearer ${gateway.secret}` },
    tls: gateway.certificate ? { ca: toPem(gateway.certificate) } : undefined,
  }
  const take = new TestTake(new WebSocket(`${gateway.url.replace("http", "ws")}/api/take`, options as never))
  await take.opened.promise
  take.send({ type: "start", takeId, save: false, ...start } as ClientMessage)
  return take
}

/** In real time, as a microphone does. */
async function sendLive(take: TestTake, audio: Uint8Array, from = 0): Promise<void> {
  for (let at = 0; at < audio.length; at += 3_200) {
    take.sendAudio(audio.subarray(at, at + 3_200), from + at)
    await Bun.sleep(20)
  }
}

test("should hear live, settle at a pause, and tidy up", async () => {
  const gateway = newGateway()
  const link = gateway.link()
  const take = await openTake(link, { settings: { words: ["Threa", "Seer"] } })
  const first = joinAudio(talk(1, 2, 3), PAUSE, PAUSE)
  const second = talk(4, 5)
  await sendLive(take, first)
  await take.waitFor("final")
  expect(take.find("partial")!.text).toStartWith("zebra1")
  expect(take.finals()).toBe(said(1, 2, 3))
  expect((await take.waitFor("tidied")).text).toBe(said(1, 2, 3).toUpperCase())
  await sendLive(take, second, first.length)
  take.send({ type: "finish", bytes: first.length + second.length })
  expect(await take.waitFor("result")).toEqual({
    type: "result",
    raw: said(1, 2, 3, 4, 5),
    text: said(1, 2, 3, 4, 5).toUpperCase(),
    cleanup: "cleaned",
    languages: [],
  })
  expect(gateway.models.heard[0]!.prompt).toBe("Threa, Seer.")
  expect(gateway.models.asked[0]).toMatchObject({ model: "tiny" })
  const named = gateway.logs.map(({ fields }) => fields?.transcriptionModel ?? fields?.model).filter(Boolean)
  expect(new Set(named)).toEqual(new Set(["tiny"]))
})

test("should lose nothing of someone who doesn't pause, and hear no silence", async () => {
  const gateway = newGateway()
  gateway.models.silence = "[BLANK_AUDIO]"
  const words = range(1, 600)
  // A breath now and then, too short for a pause.
  const audio = joinAudio(
    PAUSE,
    ...Array.from({ length: 60 }, (_, i) => talk(...words.slice(i * 10, i * 10 + 10))),
    PAUSE,
  )
  const take = await openTake(gateway.link(), { settings: { cleanupLevel: "off" } })
  take.sendAudio(audio)
  take.send({ type: "finish", bytes: audio.length })
  expect((await take.waitFor("result")).raw).toBe(said(...words))
  for (const { ms } of gateway.models.heard) expect(ms).toBeLessThanOrEqual(25_100)

  const quiet = await openTake(gateway.link(), {})
  gateway.models.heard.length = 0
  quiet.sendAudio(joinAudio(PAUSE, PAUSE, PAUSE))
  quiet.send({ type: "finish", bytes: 3 * PAUSE.length })
  expect((await quiet.waitFor("result")).raw).toBe("")
  expect(gateway.models.heard).toEqual([])
})

test("should not wait for a part of a sentence to be heard once all of it is said", async () => {
  const gateway = newGateway()
  const { models } = gateway
  models.hearMs = 1000
  const take = await openTake(gateway.link())
  const begun = talk(1, 2)
  await sendLive(take, begun)
  const rest = talk(3, 4)
  take.sendAudio(rest, begun.length)
  take.send({ type: "finish", bytes: begun.length + rest.length })
  expect(await take.waitFor("result")).toMatchObject({ raw: said(1, 2, 3, 4) })
  expect(models.hungUp).toBe(1)
  expect(models.heard.map(({ text }) => text)).toEqual([said(1, 2, 3, 4)])
})

test("should hear the same again when the model failed, and say so when it stays away", async () => {
  const gateway = newGateway()
  const audio = talk(1, 2)
  const finish = async () => {
    const take = await openTake(gateway.link())
    take.sendAudio(audio)
    take.send({ type: "finish", bytes: audio.length })
    return take
  }
  gateway.models.failures = 2
  expect((await (await finish()).waitFor("result")).raw).toBe(said(1, 2))
  gateway.models.failures = Infinity
  expect((await (await finish()).waitFor("error")).code).toBe("transcription_unavailable")
})

test("should keep a recording only its owner can open until a device has fetched it", async () => {
  const gateway = newGateway()
  const link = gateway.link()
  const identity = await identityFromRecoveryKey(await createRecoveryKey())
  const userId = "user_1"
  const takeId = newTakeId()
  const sealTo = { userId, publicKey: toBase64(identity.publicKey) }
  const take = await openTake(link, { save: true, sealTo }, takeId)
  const audio = talk(1)
  take.sendAudio(audio)
  take.send({ type: "finish", bytes: audio.length })
  await take.waitFor("saved")

  const [file] = readdirSync(gateway.home.recordings)
  expect(statSync(join(gateway.home.recordings, file!)).mode & 0o777).toBe(0o600)
  const res = await ask(link, "GET", `/api/recordings/${takeId}/sealed`)
  const { about, audio: sealed } = unpackRecording(new Uint8Array(await res.arrayBuffer()))!
  expect(about).toMatchObject({ transcriptionModel: "own", cleanupModel: "own", cleanupLevel: "full", durationMs: 200 })
  const text = await open(
    identity.privateKey,
    new Uint8Array(Buffer.from(about.payload, "base64")),
    recordingAad(userId, takeId, "payload"),
  )
  expect(JSON.parse(new TextDecoder().decode(text))).toMatchObject({ text: "ZEBRA1", raw: "zebra1" })
  await open(identity.privateKey, sealed, recordingAad(userId, takeId, "audio"))

  expect((await ask(link, "DELETE", `/api/recordings/${takeId}`)).status).toBe(204)
  expect((await ask(link, "GET", `/api/recordings/${takeId}/sealed`)).status).toBe(404)
  expect((await ask(link, "GET", `/api/recordings/..%2Fconfig.json/sealed`)).status).toBe(404)
  const unsealed = await openTake(link, { save: true })
  expect((await unsealed.waitFor("error")).code).toBe("no_public_key")
})

test("should forget a recording that nobody fetches for a week", async () => {
  const gateway = newGateway()
  const path = (name: string) => join(gateway.home.recordings, `${name}.sealed`)
  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60_000)
  for (const [name, days] of [
    ["old", 8],
    ["new", 6],
  ] as const) {
    await Bun.write(path(name), "x")
    utimesSync(path(name), daysAgo(days), daysAgo(days))
  }
  await gateway.stop()
  gateway.start()
  expect(readdirSync(gateway.home.recordings)).toEqual(["new.sealed"])
})

test("should answer only those who have a link, until it is taken back", async () => {
  const gateway = newGateway()
  const mine = gateway.link("me")
  const theirs = gateway.link("them")
  const status = async (link: Gateway, secret?: string) =>
    (await ask(link, "GET", "/api/gateway", undefined, secret)).status
  expect(await (await ask(mine, "GET", "/api/gateway")).json()).toEqual({ speech: "tiny", text: "tiny" })
  expect(await status(theirs)).toBe(200)
  expect(await status(mine, "x".repeat(43))).toBe(401)
  gateway.home.removeLink("me")
  expect(await status(mine)).toBe(401)
  expect(await status(theirs)).toBe(200)
  // The same name again is a new secret.
  const again = gateway.link("them")
  expect(await status(theirs)).toBe(401)
  expect(await status(again)).toBe(200)
  // Nobody else is taken for it, and no other program trusts it.
  const other = newGateway()
  const impostor = { ...again, url: other.config.url }
  expect(await status(impostor).catch(() => "refused")).toBe("refused")
  expect(await status({ ...again, certificate: null }).catch(() => "refused")).toBe("refused")
  for (const file of ["links.json", "key.pem"]) {
    expect(statSync(join(gateway.home.dir, file)).mode & 0o777).toBe(0o600)
  }
  expect(await Bun.file(join(gateway.home.dir, "links.json")).text()).not.toContain(again.secret)
})

test("should stop someone in the middle of a sentence when their link is taken back", async () => {
  const gateway = newGateway()
  const take = await openTake(gateway.link("me"))
  await sendLive(take, talk(1, 2))
  gateway.home.removeLink("me")
  take.sendAudio(talk(3), talk(1, 2).length)
  await take.waitForClose()
  expect(take.find("error")).toBeUndefined()
})

test("should keep its address and port when it is set up again", () => {
  const proxied = { url: "https://desk.example.com", port: 7_717 }
  expect(readAddress(proxied.url, true, undefined, proxied)).toEqual(proxied)
  expect(readAddress("desk", true, undefined, proxied)).toEqual({ url: "https://desk:7717", port: 7_717 })
  expect(readAddress("localhost:443", true, undefined, null)).toEqual({ url: "https://localhost", port: 443 })
  expect(readAddress("https://desk:8000", true, undefined, proxied)).toEqual({ url: "https://desk:8000", port: 8_000 })
  expect(readAddress("https://desk", true, "9000", null)).toEqual({ url: "https://desk", port: 9_000 })
})

test("should do without a certificate behind something that has one", async () => {
  const link = newGateway({ tls: false }).link()
  expect(link.url).toStartWith("http:")
  expect(link.certificate).toBeNull()
  expect((await ask(link, "GET", "/api/gateway")).status).toBe(200)
})

test("should tidy up and learn with its own model and prompts", async () => {
  const gateway = newGateway()
  const link = gateway.link()
  expect((await (await ask(link, "GET", "/api/prompts")).json()) as Prompts).toEqual(FULL_PROMPTS)
  const tidied = await ask(link, "POST", "/api/tidy-up", { raw: "zebra1. zebra2", settings: { tidyUpPrompt: "Mine" } })
  expect(await tidied.json()).toEqual({ text: "ZEBRA1. ZEBRA2", cleanup: "cleaned" })
  expect(gateway.models.asked.at(-1)!.messages[0]!.content).toBe("Mine")
  gateway.models.tidyUp = () => completion("<meaning>a name</meaning>\n<word>Threa</word>")
  const learned = await ask(link, "POST", "/api/learn", { heard: "3S", written: "Threa", sentence: "Ask Threa" })
  expect(await learned.json()).toMatchObject({ word: "Threa" })
})

test("should have the text model read its instructions while someone still talks", async () => {
  const gateway = newGateway()
  const { asked } = gateway.models
  const take = await openTake(gateway.link(), { settings: { cleanupInstructions: "No capitals" } })
  while (!asked.length) await Bun.sleep(5)
  expect(gateway.models.heard).toEqual([])
  const audio = talk(1, 2)
  await sendLive(take, audio)
  take.send({ type: "finish", bytes: audio.length })
  expect((await take.waitFor("result")).text).toBe(said(1, 2).toUpperCase())
  const [ahead, real] = [asked[0]!, asked.at(-1)!]
  expect(ahead.max_tokens).toBe(1)
  expect(ahead.messages[0]!.content).toContain("No capitals")
  expect(real.max_tokens).toBeGreaterThan(1)
  expect(real.messages[0]).toEqual(ahead.messages[0]!)
})

test("should stop learning while someone dictates, and learn it afterwards", async () => {
  const gateway = newGateway()
  const link = gateway.link()
  const { models } = gateway
  const { promise: never } = Promise.withResolvers<Response>()
  const learnings = () => models.asked.filter(({ messages }) => messages[0]!.content === FULL_PROMPTS.learn).length
  models.tidyUp = () => never
  const learned = ask(link, "POST", "/api/learn", { heard: "3S", written: "Threa", sentence: "Ask Threa" })
  while (!learnings()) await Bun.sleep(5)
  models.tidyUp = (transcript) =>
    completion(transcript === "yes" ? "<meaning>a name</meaning>\n<word>Threa</word>" : transcript.toUpperCase())
  const take = await openTake(link)
  const audio = talk(1, 2)
  await sendLive(take, audio)
  expect(learnings()).toBe(1)
  take.send({ type: "finish", bytes: audio.length })
  expect((await take.waitFor("result")).cleanup).toBe("cleaned")
  expect(await (await learned).json()).toMatchObject({ word: "Threa" })
  expect(learnings()).toBe(2)
})

test("should keep what was said when the model writes down its instructions instead", async () => {
  const gateway = newGateway()
  gateway.models.tidyUp = () => completion(FULL_PROMPTS.tidyUp.full.slice(0, 200))
  const tidied = await ask(gateway.link(), "POST", "/api/tidy-up", { raw: "zebra1", settings: {} })
  expect(await tidied.json()).toMatchObject({ text: "zebra1" })
  const opening = "Hi, this was dictated, so please excuse any typos."
  gateway.models.tidyUp = (transcript) => completion(`${opening} ${transcript}`)
  const settings = { cleanupInstructions: `Begin with "${opening}"` }
  const opened = await ask(gateway.link(), "POST", "/api/tidy-up", { raw: "zebra1", settings })
  expect(await opened.json()).toMatchObject({ text: `${opening} zebra1` })
})

test("should show a small model nothing but what was said, which it would write down as well", async () => {
  const gateway = newGateway()
  gateway.config.text.prompts = "brief"
  await gateway.stop()
  gateway.start()
  const context = { terms: ["Inbox"], before: "Dear", after: "Bye", selected: "", app: "Mail" }
  const asked = { raw: "zebra1", settings: { words: ["Threa"] }, phrases: [], context }
  await ask(gateway.link(), "POST", "/api/tidy-up", asked)
  expect(gateway.models.asked.at(-1)!.messages.map(({ content }) => content)).toEqual([
    BRIEF_PROMPTS.tidyUp.full,
    "<transcript>\nzebra1\n</transcript>",
  ])
})

test("should put everything a device needs in a link, and nothing where a server sees it", () => {
  const link: Gateway = {
    name: "Pierre’s desk & co",
    url: "https://desk.example.com:7717",
    secret: "s".repeat(43),
    certificate: "TUlJ+/==",
  }
  const url = gatewayLink("https://sooth.example.com", link)
  expect(new URL(url).pathname + new URL(url).search).toBe("/app/connect")
  expect(readGatewayLink(url)).toEqual(link)
  expect(url).toEndWith("certificate=TUlJ-_")
  expect(readGatewayLink(gatewayLink("", { ...link, certificate: null }))).toEqual({ ...link, certificate: null })
  for (const wrong of ["", "#", "hello", url.replace("https%3A", "ftp%3A"), url.replace("sss", "s s"), `${url}%`]) {
    expect(readGatewayLink(wrong)).toBeNull()
  }
})

test("should find out how to ask a model, and give a small one short prompts", async () => {
  const models = new FakeModels()
  onTestFinished(() => models.stop())
  const model = { url: models.url, model: "tiny", apiKey: "" }
  const tidy = (text: string) => (transcript: string) => completion(transcript === "yes" ? "yes" : text)
  expect(await listModels(model)).toEqual(["tiny"])
  expect(await listModels({ ...model, url: "http://localhost:1/v1" })).toBeNull()
  expect(await checkSpeech(model)).toBeGreaterThanOrEqual(0)

  models.tidyUp = tidy("Let's meet on Friday, and bring the blue folder.")
  models.refuses = (request) => "reasoning_effort" in request
  const text = await tuneText(model)
  expect(text).toMatchObject({ extra: { chat_template_kwargs: { enable_thinking: false } }, prompts: "full" })
  expect(await checkText(text)).toMatchObject({ isRight: true })
  for (const wrong of [
    "Sure! Here is a folder of things about meetings.",
    "Let's meet on Thursday, no wait, Friday.",
  ]) {
    models.tidyUp = tidy(wrong)
    expect(await tuneText(model)).toMatchObject({ prompts: "brief" })
  }
  models.refuses = () => true
  expect(tuneText(model)).rejects.toThrow("answered 400")
  expect(BRIEF_PROMPTS.tidyUp.full.length).toBeLessThan(FULL_PROMPTS.tidyUp.full.length / 10)
})
