import { expect, test } from "bun:test"
import type { RecordingSummary, Settings } from "@sooth/protocol"
import { joinAudio, PAUSE, speak, TestServer } from "../../../apps/server/test/harness"
import { Api, TakeClient } from "../src"
import { LiveSettings } from "../src/live-settings"
import { TakePages, type Take } from "../src/take-pages"

async function setUp() {
  const server = new TestServer()
  const user = await server.createUser()
  const api = new Api(server.baseUrl, user.token)
  const record = async () => {
    const take = new TakeClient(api, {}, {})
    take.push(joinAudio(speak(1), PAUSE))
    take.finish()
    await take.done
    return take.id
  }
  return { server, api, record }
}
const open = async (sealed: RecordingSummary) => ({ ...sealed, text: "", raw: "" }) as unknown as Take["opened"] & {}
const ids = (pages: TakePages) => pages.getState().takes.map(({ id }) => id)

test("should list a take that is saved while the list is already being refreshed", async () => {
  const { api, record } = await setUp()
  const first = await record()
  let opened = () => {}
  let hold: Promise<void> | null = null
  const pages = new TakePages(api, async (sealed) => {
    await hold
    return open(sealed)
  })
  await pages.loadMore()
  const second = await record()
  hold = new Promise((done) => (opened = done))
  const refreshing = pages.loadNew()
  const third = await record()
  void pages.loadNew()
  opened()
  await refreshing
  expect(ids(pages)).toEqual([third, second, first])
})

test("should take a take off the list also when another device had deleted it", async () => {
  const { api, record } = await setUp()
  const id = await record()
  const pages = new TakePages(api, open)
  await pages.loadMore()
  await api.deleteRecording(id)
  await pages.remove(id)
  expect(ids(pages)).toEqual([])
})

test("should keep a change that was made while the settings were asked for", async () => {
  const { api } = await setUp()
  const live = new LiveSettings(api, (await api.me()).settings)
  let answer = (_: Settings) => {}
  const refreshing = live.refresh(new Promise((done) => (answer = done)))
  const old = live.get()
  await live.change({ cleanupLevel: "light" })
  answer(old)
  await refreshing
  expect(live.get().cleanupLevel).toBe("light")
  await live.refresh(Promise.resolve({ ...old, cleanupLevel: "off" }))
  expect(live.get().cleanupLevel).toBe("off")
})
