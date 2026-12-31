import { expect, onTestFinished, test } from "bun:test"
import { readdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { PROMPT_MAX_LENGTH, type Gateway } from "@sooth/protocol"
import { reach } from "../../../apps/cli/src/gateway"
import { talk, TestGateway } from "../../../apps/gateway/test/test-gateway"
import { FAKE_PROVIDER, said, TestServer } from "../../../apps/server/test/harness"
import { Api, ApiRequestError, fetchAudio, TakeClient, type TakeError } from "../src"
import { accountKeys } from "../src/link-device"
import { LiveAccount } from "../src/live-account"
import { Proxy } from "./proxy"

const SETTINGS = { ...FAKE_PROVIDER, words: ["Threa"] }

async function setUp(options?: { tls: boolean }) {
  const server = new TestServer()
  const user = await server.createUser()
  const proxy = new Proxy(server.baseUrl)
  const gateway = new TestGateway(options)
  onTestFinished(async () => {
    proxy.stop()
    await gateway.close()
  })
  const load = (url = server.baseUrl) =>
    LiveAccount.load(new Api(url, user.token), accountKeys(user.id, user.identity), reach)
  const live = await load(proxy.url)
  const seen: string[] = []
  const start = (save = true) =>
    new TakeClient(
      live.models,
      { settings: SETTINGS, save },
      { interrupted: (_, { code, gateway }) => void seen.push(`${code} ${gateway ?? "home"}`) },
    )
  const api = new Api(server.baseUrl, user.token)
  const recordings = () => Array.fromAsync(api.recordings())
  const waiting = () => readdirSync(gateway.home.recordings)
  return { server, user, proxy, gateway, live, load, start, seen, api, recordings, waiting }
}

const say = (take: TakeClient, ...words: number[]) => {
  take.push(talk(...words))
  take.finish()
}
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => "none",
    ({ code, gateway }: TakeError) => `${code} ${gateway ?? "home"}`,
  )
async function until(check: () => unknown): Promise<void> {
  const deadline = Date.now() + 8_000
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${check}`)
    await Bun.sleep(5)
  }
}

test("should connect once for every device, and bring home what the gateway heard", async () => {
  const { server, user, gateway, live, load, start, api, recordings, waiting } = await setUp()
  await live.settings.connectGateway(gateway.link())
  const other = await load()
  expect(other.settings.getGateway()).toMatchObject({ name: "Desk", on: true, meanwhile: false })

  const take = start()
  say(take, 1, 2)
  expect(await take.result).toEqual({ raw: said(1, 2), text: said(1, 2).toUpperCase(), cleanup: "cleaned" })
  await take.done
  const [recording] = await recordings()
  expect(recording).toMatchObject({ id: take.id, transcriptionModel: "own", cleanupModel: "own" })
  await other.takes.loadMore()
  expect(other.takes.getState().takes[0]!.opened).toMatchObject({ raw: said(1, 2), words: ["Threa"] })
  const audio = await fetchAudio(api, user.identity.privateKey, user.id, take.id)
  expect(new TextDecoder().decode(audio.subarray(0, 4))).toBe("OggS")
  await until(() => !waiting().length)
  // Sooth's own models heard nothing of it.
  expect(server.provider.urls).toEqual([])
  expect(server.openRouter.requests).toEqual([])
})

test("should ask the gateway for the rest too, also without a certificate, and Sooth again when it is off", async () => {
  const { server, gateway, live } = await setUp({ tls: false })
  await live.settings.connectGateway(gateway.link())
  const ask = () => live.models.tidyUp({ raw: "zebra one", settings: SETTINGS })
  const correction = { heard: "3A", written: "Threa", sentence: "Ask Threa" }
  expect(await ask()).toEqual({ text: "ZEBRA ONE", cleanup: "cleaned" })
  await live.models.learn(correction)
  expect((await live.models.prompts()).learn).toBeString()
  expect(gateway.models.asked).toHaveLength(2)
  expect(server.openRouter.requests).toHaveLength(0)

  await live.settings.changeGateway({ on: false })
  await ask()
  await live.models.learn(correction)
  expect(gateway.models.asked).toHaveLength(2)
  expect(server.openRouter.requests).toHaveLength(2)

  // The link may be gone, but someone who disconnected doesn't want it either.
  await live.settings.changeGateway({ on: true, meanwhile: true })
  await gateway.stop()
  expect(await ask().catch(({ code }: ApiRequestError) => code)).toBe("unreachable")
  await live.models.learn(correction)
  expect(server.openRouter.requests).toHaveLength(3)
  await live.settings.disconnectGateway()
  expect(live.settings.getGateway()).toBeNull()
})

test("should keep what was said until the gateway is there, and send Sooth none of it", async () => {
  const { server, gateway, live, start, seen, recordings } = await setUp()
  await live.settings.connectGateway(gateway.link())
  await gateway.stop()
  const take = start()
  say(take, 1, 2, 3)
  await until(() => seen.length >= 2)
  expect(new Set(seen)).toEqual(new Set(["unreachable Desk"]))
  gateway.start()
  expect((await take.result).raw).toBe(said(1, 2, 3))
  await take.done
  expect(await recordings()).toHaveLength(1)
  expect(server.provider.urls).toEqual([])
})

test("should let Sooth's models hear all of it meanwhile, when someone wants that", async () => {
  const { gateway, live, start, recordings, waiting } = await setUp()
  await live.settings.connectGateway(gateway.link())
  await live.settings.changeGateway({ meanwhile: true })
  // It is there, but its speech model isn't.
  gateway.models.failures = Infinity
  const failing = start()
  say(failing, 1, 2)
  await failing.done
  gateway.models.failures = 0
  const away = start()
  away.push(talk(3))
  await gateway.stop()
  away.push(talk(4))
  away.finish()
  await away.done
  const saved = await recordings()
  expect(saved.map(({ id }) => id)).toEqual([away.id, failing.id])
  for (const { transcriptionModel } of saved) expect(transcriptionModel).not.toBe("own")
  expect(waiting()).toEqual([])
})

test("should bring it home once Sooth is there, and hear it again when the gateway lost it", async () => {
  const { proxy, gateway, live, start, seen, recordings, waiting } = await setUp()
  await live.settings.connectGateway(gateway.link())
  proxy.refuse = true
  proxy.cut()
  const take = start()
  say(take, 1)
  expect((await take.result).raw).toBe(said(1))
  await until(() => seen.length >= 2)
  expect(new Set(seen)).toEqual(new Set(["unreachable home"]))
  await gateway.stop()
  for (const file of waiting()) rmSync(join(gateway.home.recordings, file))
  gateway.start()
  proxy.refuse = false
  await take.done
  expect(await recordings()).toHaveLength(1)
})

test("should keep nothing anywhere of a take that is cancelled, whatever can be reached", async () => {
  const { proxy, gateway, live, start, seen, recordings, waiting } = await setUp()
  await live.settings.connectGateway(gateway.link())
  const spoken = start()
  spoken.push(talk(1))
  await until(() => gateway.models.heard.length)
  spoken.cancel()
  expect(await failure(spoken.done)).toBe("cancelled home")

  proxy.refuse = true
  proxy.cut()
  const heard = start()
  say(heard, 1)
  await until(() => seen.length)
  heard.cancel()
  proxy.refuse = false
  expect(await failure(heard.done)).toBe("cancelled home")

  const away = start()
  away.push(talk(1))
  await until(() => gateway.models.heard.length > 2)
  await gateway.stop()
  away.cancel()
  expect(await failure(away.done)).toBe("cancelled home")
  gateway.start()
  await until(() => !waiting().length)
  expect(await recordings()).toEqual([])
})

test("should say that the gateway doesn't know the link any more, and trust no other certificate", async () => {
  const { gateway, live, start, seen, recordings } = await setUp()
  const link = gateway.link("phone")
  await live.settings.connectGateway(link)
  // That is for one that can't be reached.
  await live.settings.changeGateway({ meanwhile: true })
  gateway.home.removeLink("phone")
  // Nothing of it is lost: it goes on once they connect it again.
  const take = start()
  say(take, 1)
  await until(() => seen.length >= 2)
  expect(new Set(seen)).toEqual(new Set(["not_linked Desk"]))
  const givenUp = start()
  givenUp.giveUp()
  expect(await failure(givenUp.result)).toBe("unreachable Desk")
  await live.settings.connectGateway(gateway.link("phone"))
  await take.done
  expect(await recordings()).toHaveLength(1)

  const other = new TestGateway()
  onTestFinished(() => other.close())
  const about = (gateway: Gateway) =>
    reach(gateway)
      .about()
      .then(
        () => "there",
        ({ code }: ApiRequestError) => code,
      )
  const real = other.link()
  expect(await about(real)).toBe("there")
  expect(await about({ ...real, certificate: link.certificate })).toBe("unreachable")
  expect(await about({ ...real, certificate: null })).toBe("unreachable")
  const socket = (gateway: Gateway) => {
    const opening = Promise.withResolvers<string>()
    const socket = reach(gateway).openSocket("/api/take")
    socket.addEventListener("open", () => opening.resolve("there"))
    socket.addEventListener("close", () => opening.resolve("refused"))
    return opening.promise.finally(() => socket.close())
  }
  const byNumber = { ...real, url: real.url.replace("localhost", "127.0.0.1") }
  expect(await socket(real)).toBe("there")
  expect(await socket(byNumber)).toBe("there")
  expect(await socket({ ...byNumber, certificate: link.certificate })).toBe("refused")
})

test("should do as the settings say now with what still waits", async () => {
  const { proxy, gateway, live, start, seen, recordings } = await setUp()
  await live.settings.connectGateway(gateway.link())
  await gateway.stop()
  const take = start()
  say(take, 1)
  await until(() => seen.length)
  await live.settings.changeGateway({ meanwhile: true })
  await take.done

  // Neither can be reached, so it is for the first that can.
  proxy.refuse = true
  proxy.cut()
  const later = start()
  say(later, 2)
  seen.length = 0
  await until(() => seen.length >= 2)
  gateway.start()
  expect((await later.result).raw).toBe(said(2))
  expect(later.byOwnModels).toBe(true)
  proxy.refuse = false
  await later.done

  await live.settings.changeGateway({ meanwhile: false })
  await gateway.stop()
  const last = start()
  say(last, 3)
  await until(() => seen.length > 4)
  await live.settings.disconnectGateway()
  await last.done
  const models = (await recordings()).map(({ transcriptionModel }) => transcriptionModel === "own")
  expect(models).toEqual([false, true, false])
})

test("should not wait long for a gateway that says nothing", async () => {
  const { gateway, live, recordings } = await setUp()
  const silent = new Proxy(gateway.config.url)
  onTestFinished(() => silent.stop())
  silent.freeze = true
  await live.settings.connectGateway({ ...gateway.link(), url: silent.url.replace("http:", "https:") })
  await live.settings.changeGateway({ meanwhile: true })
  const take = new TakeClient(live.models, { settings: SETTINGS }, {}, 300)
  const startedAt = Date.now()
  say(take, 1)
  await take.done
  expect(Date.now() - startedAt).toBeLessThan(2_000)
  expect(await recordings()).toHaveLength(1)
})

test("should keep a whole prompt by itself, on every device, and say when it is too long", async () => {
  const { live, load } = await setUp()
  await live.settings.change({ tidyUpPrompt: "Tidy zebras", cleanupLevel: "light" })
  await live.settings.change({ learnPrompt: "x".repeat(PROMPT_MAX_LENGTH) })
  const other = await load()
  expect(other.settings.get()).toMatchObject({ tidyUpPrompt: "Tidy zebras", cleanupLevel: "light", changePrompt: "" })
  expect(other.settings.get().learnPrompt).toHaveLength(PROMPT_MAX_LENGTH)
  // More than a take may have, or more than fits in a piece.
  for (const changePrompt of ["x".repeat(PROMPT_MAX_LENGTH + 1), "é".repeat(PROMPT_MAX_LENGTH)]) {
    const tooLong = live.settings.change({ changePrompt })
    expect(await tooLong.catch(({ code }: ApiRequestError) => code)).toBe("prompt_too_long")
  }
  await other.settings.change({ tidyUpPrompt: "" })
  expect((await load()).settings.get().tidyUpPrompt).toBe("")
})
