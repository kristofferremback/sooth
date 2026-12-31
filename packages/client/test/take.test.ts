import { afterEach, expect, onTestFinished, test } from "bun:test"
import { rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { StartMessageInput } from "@sooth/protocol"
import { completion, FAKE_PROVIDER, joinAudio, PAUSE, range, said, speak, TestServer } from "../../../apps/server/test/harness"
import { hum, LOUD, ONLY_MY_VOICE, QUIET, TwoVoices } from "../../../apps/server/test/two-voices"
import { Api, TakeClient, type TakeError } from "../src"
import { Proxy } from "./proxy"

const proxies: Proxy[] = []
afterEach(() => {
  for (const proxy of proxies.splice(0)) proxy.stop()
})

async function setUp(
  deps?: ConstructorParameters<typeof TestServer>[0],
  silenceMs?: number,
  env?: Record<string, string>,
) {
  const server = new TestServer(deps, env)
  const user = await server.createUser()
  const proxy = new Proxy(server.baseUrl)
  proxies.push(proxy)
  const api = new Api(proxy.url, user.token)
  const lives: [string, string][] = []
  const interruptions: { attempt: number; code: string }[] = []
  const start = (options: Omit<StartMessageInput, "type" | "takeId"> = {}) =>
    new TakeClient(api, { ...options, settings: { ...FAKE_PROVIDER, ...options.settings } }, {
      live: (settled, partial) => void lives.push([settled, partial]),
      interrupted: (attempt, { code }) => void interruptions.push({ attempt, code }),
    }, silenceMs)
  const recordings = () => Array.fromAsync(api.recordings())
  return { server, user, proxy, api, lives, interruptions, start, recordings }
}

async function until(check: () => unknown): Promise<void> {
  const deadline = Date.now() + 4_000
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${check}`)
    await Bun.sleep(5)
  }
}
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => "none",
    (error: TakeError) => error.code,
  )

test("should show live words, then the result, then be done when audio is pushed as it is recorded", async () => {
  const { start, lives, recordings } = await setUp()
  const take = start()
  const audio = joinAudio(speak(1, 2), PAUSE, speak(3))
  // Chunks as a microphone gives them: any size, and reused after the call.
  const buffer = new Uint8Array(1_000)
  for (let at = 0; at < audio.length; at += buffer.length) {
    const chunk = audio.subarray(at, at + buffer.length)
    buffer.set(chunk)
    take.push(buffer.subarray(0, chunk.length))
  }
  await until(() => lives.some(([settled, partial]) => settled === said(1, 2) && partial === said(3)))
  take.finish()
  expect(await take.result).toEqual({ text: said(1, 2, 3).toUpperCase(), raw: said(1, 2, 3), cleanup: "cleaned" })
  await take.done
  expect((await recordings()).map(({ id }) => id)).toEqual([take.id])
})

test("should take back what someone else said once the user is heard", async () => {
  const provider = new TwoVoices()
  onTestFinished(() => provider.stop())
  const { api } = await setUp(provider.deps, undefined, provider.env)
  const seen: string[] = []
  const take = new TakeClient(
    api,
    { settings: ONLY_MY_VOICE },
    {
      live: (settled) => void (settled && !seen.includes(settled) && seen.push(settled)),
      tidied: (tidied) => void seen.push(tidied?.text ?? "not tidied"),
    },
  )
  take.push(joinAudio(hum(QUIET, 300), hum(0, 1_000)))
  await until(() => seen.includes("TV1 TV2 TV3"))
  take.push(joinAudio(hum(LOUD, 300), hum(0, 1_000)))
  await until(() => seen.includes("MINE4 MINE5 MINE6"))
  take.finish()
  expect((await take.result).raw).toBe("mine4 mine5 mine6")
  await take.done
  expect(seen).toEqual(["tv1 tv2 tv3", "TV1 TV2 TV3", "not tidied", "mine4 mine5 mine6", "MINE4 MINE5 MINE6"])
})

test("should send only what is missing when the connection drops mid-take", async () => {
  const { server, start, proxy, lives, interruptions } = await setUp()
  const take = start()
  take.push(joinAudio(speak(1, 2, 3), PAUSE))
  await until(() => lives.some(([settled]) => settled === said(1, 2, 3)))
  proxy.refuse = true
  proxy.cut()
  await until(() => interruptions.length >= 2)
  take.push(speak(4, 5))
  take.finish()
  proxy.refuse = false
  expect((await take.result).raw).toBe(said(1, 2, 3, 4, 5))
  await take.done
  expect(interruptions.slice(0, 2)).toEqual([
    { attempt: 1, code: "unreachable" },
    { attempt: 2, code: "unreachable" },
  ])
  // The take went on in the same provider session, so the server never lost it.
  expect(server.provider.urls.length).toBe(1)
})

test("should go on over a new connection when the old one goes silent", async () => {
  const { server, start, proxy, lives, interruptions } = await setUp({ timing: { aliveMs: 50 } }, 300)
  const take = start()
  take.push(joinAudio(speak(1, 2, 3), PAUSE))
  await until(() => lives.some(([settled]) => settled === said(1, 2, 3)))
  // Nothing is said for longer than the limit, but the server is there.
  await Bun.sleep(500)
  expect(interruptions).toEqual([])
  proxy.freeze = true
  take.push(speak(4, 5))
  await until(() => interruptions.length)
  expect(interruptions[0]).toEqual({ attempt: 1, code: "unreachable" })
  proxy.freeze = false
  take.finish()
  expect((await take.result).raw).toBe(said(1, 2, 3, 4, 5))
  await take.done
  expect(server.provider.urls.length).toBe(1)
})

test("should send everything again when the server restarted", async () => {
  const { server, start, lives, recordings } = await setUp()
  const take = start()
  take.push(joinAudio(speak(1, 2, 3), PAUSE))
  await until(() => lives.some(([settled]) => settled === said(1, 2, 3)))
  await server.restart()
  take.push(speak(4))
  take.finish()
  expect((await take.result).raw).toBe(said(1, 2, 3, 4))
  await take.done
  expect(await recordings()).toHaveLength(1)
})

test("should start before the server can be reached, and lose nothing", async () => {
  const { start, proxy, interruptions } = await setUp()
  proxy.refuse = true
  const take = start()
  take.push(speak(...range(1, 5)))
  await until(() => interruptions.length)
  proxy.refuse = false
  take.finish()
  expect((await take.result).raw).toBe(said(...range(1, 5)))
  await take.done
})

test("should deliver the result and keep trying to save when storage is down", async () => {
  const { server, user, start, interruptions, recordings } = await setUp()
  writeFileSync(join(server.blobDir, user.id), "in the way")
  const take = start()
  take.push(speak(1))
  take.finish()
  expect((await take.result).raw).toBe(said(1))
  await until(() => interruptions.length)
  expect(interruptions[0]).toEqual({ attempt: 1, code: "save_failed" })
  rmSync(join(server.blobDir, user.id))
  await take.done
  expect(await recordings()).toHaveLength(1)
})

test("should store nothing when a finished take is cancelled while disconnected", async () => {
  const { server, start, proxy, interruptions, recordings } = await setUp()
  const answer = Promise.withResolvers<void>()
  server.openRouter.answer = () => answer.promise.then(() => completion("One"))
  const take = start()
  take.push(joinAudio(speak(1), PAUSE))
  take.finish()
  await until(() => server.openRouter.requests.length)
  proxy.refuse = true
  proxy.cut()
  await until(() => interruptions.length)
  take.cancel()
  answer.resolve()
  await until(() => server.blobs().length)
  proxy.refuse = false
  expect(await failure(take.done)).toBe("cancelled")
  expect(await failure(take.result)).toBe("cancelled")
  expect(await recordings()).toEqual([])
  expect(server.blobs()).toEqual([])
})

test("should be done after the result when nothing is to be saved", async () => {
  const { start, recordings } = await setUp()
  const unsaved = start({ save: false })
  unsaved.push(speak(1))
  unsaved.finish()
  await unsaved.done
  const silent = start()
  silent.push(PAUSE)
  silent.finish()
  await silent.done
  expect((await silent.result).raw).toBe("")
  expect(await recordings()).toEqual([])
})

test("should stop at once when trying again can't help", async () => {
  const { server, user, api, start, interruptions } = await setUp()
  expect(await failure(start({ settings: { transcriptionModel: "soniox/stt-rt-v6" } }).result)).toBe(
    "transcription_unavailable",
  )
  const device = (await api.devices())[0]!
  await server.request("DELETE", `/api/devices/${device.id}`, user.cookie)
  expect(await failure(start().result)).toBe("unauthorized")
  expect(interruptions).toEqual([])
})

test("should reject with the last problem when told to give up", async () => {
  const { start, proxy, interruptions } = await setUp()
  proxy.refuse = true
  const take = start()
  await until(() => interruptions.length)
  take.giveUp()
  expect(await failure(take.result)).toBe("unreachable")
  const count = proxy.connections
  await Bun.sleep(600)
  expect(proxy.connections).toBe(count)
})
