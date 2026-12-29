import { expect, test } from "bun:test"
import type { PersonUsage } from "@sooth/protocol"
import { completion, joinAudio, newTakeId, PAUSE, speak, TestServer, type TestUser } from "./harness"

const DEEPGRAM_WITH_WORDS_PER_HOUR = 0.426

async function dictate(server: TestServer, user: TestUser, audio: Uint8Array, save = true): Promise<string> {
  const takeId = newTakeId()
  const take = await server.openTake(user.token, { takeId, save })
  take.sendAudio(audio)
  take.send({ type: "finish", bytes: audio.length })
  await take.waitFor(save ? "saved" : "result")
  return takeId
}

async function readUsage(server: TestServer, credentials: string, from = 0, to = Date.now() + 1): Promise<PersonUsage[]> {
  const res = await server.request("GET", `/api/usage?from=${from}&to=${to}`, credentials)
  expect(res.status).toBe(200)
  return (await res.json()) as PersonUsage[]
}

test("should count what everyone used, also for takes that are deleted or not saved", async () => {
  const server = new TestServer()
  const owner = await server.createUser()
  await server.request("POST", "/api/invites", owner.cookie, { email: "friend@example.com" })
  const friend = await server.createUser("friend@example.com")
  const start = Date.now()
  const deleted = await dictate(server, friend, speak(1, 2))
  await dictate(server, friend, speak(3), false)
  await server.request("DELETE", `/api/recordings/${deleted}`, friend.token)
  await dictate(server, owner, speak(4))

  const speech = (takes: number, audioMs: number) => ({
    kind: "speech" as const,
    model: "deepgram/nova-3" as const,
    takes,
    audioMs,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: expect.closeTo((audioMs / 3_600_000) * DEEPGRAM_WITH_WORDS_PER_HOUR, 10) as number,
  })
  const tidyUp = (takes: number) => ({
    kind: "tidyUp" as const,
    model: "openai/gpt-6-luna" as const,
    takes,
    audioMs: 0,
    inputTokens: 10 * takes,
    outputTokens: 5 * takes,
    costUsd: expect.closeTo(0.001 * takes, 10) as number,
  })
  const ofFriend = { email: "friend@example.com", lines: [speech(2, 300), tidyUp(2)] }
  const ofOwner = { email: "owner@example.com", lines: [speech(1, 100), tidyUp(1)] }
  expect(await readUsage(server, owner.cookie)).toEqual([ofFriend, ofOwner])
  expect(await readUsage(server, friend.token)).toEqual([ofFriend])
  expect(await readUsage(server, owner.cookie, 0, start)).toEqual([])
  expect((await server.request("GET", "/api/usage?from=x&to=1", owner.cookie)).status).toBe(400)
  expect((await server.request("GET", "/api/usage?from=0&to=1", null)).status).toBe(401)
})

test("should count tidying up that nobody waited for, as it is paid for", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const late = Promise.withResolvers<void>()
  server.openRouter.answer = async ({ transcript }) => {
    if (server.openRouter.requests.length === 1) await late.promise
    return completion(transcript)
  }
  const first = joinAudio(speak(1), PAUSE)
  const take = await server.openTake(user.token, { takeId: newTakeId() })
  take.sendAudio(first)
  await take.until(() => server.openRouter.requests.length === 1)
  take.sendAudio(speak(2), first.length)
  take.send({ type: "finish", bytes: first.length + 3200 })
  await take.waitFor("saved")
  late.resolve()
  const tokens = async () => (await readUsage(server, user.token))[0]!.lines.find(({ kind }) => kind === "tidyUp")!
  while ((await tokens()).inputTokens < 20) await Bun.sleep(5)
  expect(await tokens()).toMatchObject({ takes: 1, inputTokens: 20, outputTokens: 10 })
})
