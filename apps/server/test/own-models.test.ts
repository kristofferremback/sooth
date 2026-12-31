import { expect, test } from "bun:test"
import { open, recordingAad } from "@sooth/crypto"
import { OWN_MODEL, type Me, type PersonUsage, type Prompts, type RecordingPage } from "@sooth/protocol"
import { packRecording, unpackRecording, type SealedAbout } from "@sooth/protocol/sealed-recording"
import { sealTake } from "../src/recordings"
import { completion, joinAudio, newTakeId, PAUSE, speak, TestServer, type TestUser } from "./harness"

const HOUR_MS = 60 * 60_000

/** As a gateway hands it to one of the owner's devices. */
async function sealedElsewhere(user: TestUser, id: string, about: Partial<SealedAbout> = {}): Promise<Uint8Array> {
  const sealed = await sealTake({
    id,
    userId: user.id,
    publicKey: user.identity.publicKey,
    createdAt: 1_000,
    pcm: speak(1, 2, 3),
    models: { transcriptionModel: OWN_MODEL.id, cleanupModel: OWN_MODEL.id, cleanupLevel: "full" },
    payload: { text: "Zebra", raw: "zebra", cleanup: "cleaned", words: [], context: { terms: [] } },
  } as never)
  return packRecording({ about: { ...sealed.about, ...about }, audio: sealed.audio })
}

async function upload(server: TestServer, credentials: string, id: string, body: Uint8Array): Promise<number> {
  const res = await fetch(`${server.baseUrl}/api/recordings/${id}`, {
    method: "PUT",
    headers: { authorization: `Bearer ${credentials}` },
    body: body as never,
  })
  return res.status
}

async function read<T>(server: TestServer, user: TestUser, path: string): Promise<T> {
  return (await (await server.request("GET", path, user.token)).json()) as T
}

test("should keep a recording that someone's own models made, once, and only for its owner", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  await server.request("POST", "/api/invites", user.cookie, { email: "friend@example.com" })
  const friend = await server.createUser("friend@example.com")
  const id = newTakeId()
  const sealed = await sealedElsewhere(user, id)
  expect(await upload(server, user.token, id, sealed)).toBe(204)
  expect(await upload(server, user.token, id, sealed)).toBe(204)

  const { recordings } = await read<RecordingPage>(server, user, "/api/recordings")
  expect(recordings).toHaveLength(1)
  expect(recordings[0]).toMatchObject({ id, createdAt: 1_000, durationMs: 300, transcriptionModel: "own" })
  const audio = await server.request("GET", `/api/recordings/${id}/audio`, user.token)
  const opened = await open(
    user.identity.privateKey,
    new Uint8Array(await audio.arrayBuffer()),
    recordingAad(user.id, id, "audio"),
  )
  expect(new TextDecoder().decode(opened.subarray(0, 4))).toBe("OggS")
  expect((await server.request("GET", `/api/recordings/${id}`, friend.token)).status).toBe(404)

  const usage = await read<PersonUsage[]>(server, friend, `/api/usage?from=0&to=${Date.now() + 1}`)
  expect(usage).toEqual([])
  const own = await read<PersonUsage[]>(server, user, `/api/usage?from=0&to=${Date.now() + 1}`)
  expect(own[0]!.lines).toMatchObject([{ kind: "speech", model: "own", takes: 1, audioMs: 300, costUsd: 0 }])
})

test("should refuse an upload that is no recording, or more than one can be", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const id = newTakeId()
  const sealed = await sealedElsewhere(user, id)
  expect(await upload(server, "nobody", id, sealed)).toBe(401)
  expect(await upload(server, user.token, "..", sealed)).not.toBe(204)
  expect(await upload(server, user.token, "short", sealed)).toBe(400)
  expect(await upload(server, user.token, id, new Uint8Array(3))).toBe(400)
  expect(await upload(server, user.token, id, sealed.subarray(0, 40))).toBe(400)
  expect(await upload(server, user.token, id, new Uint8Array(1_000).fill(255))).toBe(400)
  const { about, audio } = unpackRecording(sealed)!
  expect(await upload(server, user.token, id, packRecording({ about, audio: new Uint8Array(60_000) }))).toBe(413)
  const long = { ...about, payload: Buffer.alloc(150_000).toString("base64") }
  expect(await upload(server, user.token, id, packRecording({ about: long, audio }))).toBe(413)
  expect((await read<RecordingPage>(server, user, "/api/recordings")).recordings).toEqual([])
  expect(server.blobs()).toEqual([])
})

test("should leave the free hour alone, and take a day of audio a day", async () => {
  const server = new TestServer({}, { FREE_MONTHLY_USD: "20" })
  const friend = await server.createUser("friend@example.com")
  const send = async (durationMs: number) => {
    const id = newTakeId()
    return upload(server, friend.token, id, await sealedElsewhere(friend, id, { durationMs }))
  }
  for (let i = 0; i < 22; i++) expect(await send(HOUR_MS)).toBe(204)
  // At once, which must not let more through.
  const statuses = await Promise.all(Array.from({ length: 5 }, () => send(HOUR_MS)))
  expect(statuses.sort()).toEqual([204, 204, 429, 429, 429])
  // One that says it is empty takes room too.
  expect(await send(0)).toBe(429)
  expect((await read<Me>(server, friend, "/api/me")).free!.usedMs).toBe(0)
})

test("should not bring back a recording that was deleted before it came here again", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const id = newTakeId()
  const sealed = await sealedElsewhere(user, id)
  expect(await upload(server, user.token, id, sealed)).toBe(204)
  expect((await server.request("DELETE", `/api/recordings/${id}`, user.token)).status).toBe(204)
  expect(await upload(server, user.token, id, sealed)).toBe(204)
  expect((await read<RecordingPage>(server, user, "/api/recordings")).recordings).toEqual([])
  expect(server.blobs()).toEqual([])
})

test("should give the prompts it uses, and use someone's own in their place", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const { openRouter } = server
  const prompts = await read<Prompts>(server, user, "/api/prompts")
  const ask = async (settings: object) => {
    openRouter.requests.length = 0
    const take = await server.openTake(user.token, {
      takeId: newTakeId(),
      settings: { ...settings, cleanupInstructions: "Mind the stripes" },
      context: { selected: "Zebra" },
    } as never)
    const audio = joinAudio(speak(1), PAUSE)
    take.sendAudio(audio)
    take.send({ type: "finish", bytes: audio.length })
    await take.waitFor("saved")
    const change = openRouter.requests.find((request) => request.user.includes("<selected_text>"))!
    const tidyUp = openRouter.requests.find((request) => !request.user.includes("<selected_text>"))!
    return { change: change.system, tidyUp: tidyUp.system }
  }
  const ours = await ask({})
  expect(ours.tidyUp).toStartWith(prompts.tidyUp.full)
  expect(ours.change).toStartWith(prompts.change)
  const own = await ask({ tidyUpPrompt: "Tidy zebras", changePrompt: "Change zebras" })
  expect(own.tidyUp).toStartWith("Tidy zebras")
  expect(own.change).toStartWith("Change zebras")
  for (const prompt of [own.tidyUp, own.change]) expect(prompt).toContain("Mind the stripes")
  expect(own.tidyUp).not.toContain(prompts.tidyUp.full.slice(0, 40))

  const correction = { heard: "3A", written: "Threa", sentence: "Ask Threa" }
  await server.request("POST", "/api/learn", user.token, correction)
  expect(openRouter.requests.at(-1)!.system).toBe(prompts.learn)
  await server.request("POST", "/api/learn", user.token, { ...correction, learnPrompt: "Learn zebras" })
  expect(openRouter.requests.at(-1)!.system).toBe("Learn zebras")
  expect(JSON.stringify(server.logs).toLowerCase()).not.toMatch(/zebra|stripes/)
})

test("should leave out what a model thought out loud", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  server.openRouter.answer = () => completion("\n<think>\nThey said zebra1.\n</think>\n\nZebra one.")
  const take = await server.openTake(user.token, { takeId: newTakeId() })
  take.sendAudio(speak(1))
  take.send({ type: "finish", bytes: 3200 })
  expect((await take.waitFor("result")).text).toBe("Zebra one.")
})
