import { expect, test } from "bun:test"
import type { RecordingSummary } from "@sooth/protocol"
import type { WriteAgain } from "../src/runs"
import { FAKE_PROVIDER, joinAudio, PAUSE, speak, TestServer } from "../../../apps/server/test/harness"
import { Api, ApiRequestError, TakeClient } from "../src"
import { accountKeys } from "../src/link-device"
import { LiveAccount, type KeptAccount } from "../src/live-account"
import { TakePages, type Take } from "../src/take-pages"
import { monthOf } from "../src/time"
import { describeWordCount } from "../src/word-count"
import { Proxy } from "./proxy"
import { settingsOn } from "./settings"

async function setUp() {
  const server = new TestServer()
  const user = await server.createUser()
  const api = new Api(server.baseUrl, user.token)
  const record = async (...words: number[]) => {
    const take = new TakeClient(api, { settings: FAKE_PROVIDER }, {})
    take.push(joinAudio(speak(...(words.length ? words : [1])), PAUSE))
    take.finish()
    await take.done
    return take.id
  }
  const { identity } = user
  const load = (through: Api) => LiveAccount.load(through, accountKeys(user.id, identity), null)
  const loadFrom = (url: string) => load(new Api(url, user.token))
  const resumeFrom = (url: string, kept: KeptAccount, keys = accountKeys(user.id, identity)) =>
    LiveAccount.resume(new Api(url, user.token), keys, null, kept)
  const settings = () => settingsOn(server.baseUrl, user.token, identity.pieces)
  return { server, user, api, record, load, loadFrom, resumeFrom, settings }
}
const open = async (sealed: RecordingSummary) => ({ ...sealed, text: "", raw: "" }) as unknown as Take["opened"] & {}
const ids = (pages: TakePages) => pages.getState().takes.map(({ id }) => id)

async function until(check: () => unknown): Promise<void> {
  const deadline = Date.now() + 4_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${check}`)
    await Bun.sleep(5)
  }
}

test("should show what another device changes while it changes, and after the connection was gone", async () => {
  const { server, api, record, loadFrom, settings } = await setUp()
  const first = await record()
  const proxy = new Proxy(server.baseUrl)
  const account = await loadFrom(proxy.url)
  await account.takes.loadMore()
  const stop = account.listen()
  const other = await settings()

  await other.changeWords({ add: ["Anna"] })
  await other.change({ cleanupLevel: "light", cleanupInstructions: "No full stops." })
  await until(() => account.settings.get().cleanupLevel === "light" && account.settings.get().cleanupInstructions)
  expect(account.settings.get().words).toEqual(["Anna"])
  const second = await record()
  await until(() => ids(account.takes).length === 2)
  expect(account.takes.getState().takes[0]!.opened!.text).toBe("ZEBRA1")

  proxy.refuse = true
  proxy.cut()
  await other.changeWords({ add: ["Bo"], remove: ["anna"] })
  await api.deleteRecording(first)
  proxy.refuse = false
  await until(() => account.settings.get().words.join() === "Bo")
  await until(() => ids(account.takes).join() === second)

  stop()
  await other.changeWords({ remove: ["Bo"] })
  await Bun.sleep(50)
  expect(account.settings.get().words).toEqual(["Bo"])
  proxy.stop()
})

test("should have everything that a device kept before the server answers, and then what changed meanwhile", async () => {
  const { server, user, api, record, loadFrom, resumeFrom, settings } = await setUp()
  const [gone, stays] = [await record(1), await record(2)]
  const other = await settings()
  await other.changeWords({ add: ["Anna", "Bo"] })
  const before = await loadFrom(server.baseUrl)
  await before.takes.loadMore()
  const kept = JSON.parse(JSON.stringify(before.keep())) as KeptAccount

  const proxy = new Proxy(server.baseUrl)
  proxy.refuse = true
  const account = resumeFrom(proxy.url, kept)
  expect(account.settings.get().words).toEqual(["Anna", "Bo"])
  expect(account.takes.getState()).toEqual({ ...before.takes.getState(), status: "more" })

  await api.deleteRecording(gone)
  await other.changeWords({ remove: ["Bo"] })
  const added = await record(3)
  proxy.refuse = false
  const stop = account.listen()
  await account.takes.loadMore()
  await until(() => ids(account.takes).join() === [added, stays].join())
  await until(() => account.settings.get().words.join() === "Anna")
  stop()

  // The Keystore can fail for a moment.
  const keys = accountKeys(user.id, user.identity)
  const failing = { ...keys, pieces: { ...keys.pieces, open: () => Promise.reject(new Error("Not now")) } }
  const without = await LiveAccount.load(api, failing, null)
  const again = resumeFrom(server.baseUrl, without.keep())
  await again.takes.loadMore()
  expect(again.settings.get().words).toEqual(["Anna"])
  proxy.stop()
})

test("should keep both changes when two devices change the same settings at once", async () => {
  const { settings } = await setUp()
  const [phone, laptop] = [await settings(), await settings()]
  await Promise.all([
    phone.change({ cleanupLevel: "light" }),
    laptop.change({ transcriptionModel: "soniox/stt-rt-v6" }),
    phone.changeWords({ add: ["Anna", "kubernetes", "Kubernetes"] }),
    laptop.changeWords({ add: ["Bo", "anna"] }),
  ])
  const { words, ...choices } = (await settings()).get()
  expect(choices).toMatchObject({ cleanupLevel: "light", transcriptionModel: "soniox/stt-rt-v6" })
  expect(words.map((word) => word.toLowerCase()).toSorted()).toEqual(["anna", "bo", "kubernetes"])
  expect(words).toContain("Kubernetes")
})

test("should learn what a word was heard as, and take that back", async () => {
  const { settings } = await setUp()
  const [phone, laptop] = [await settings(), await settings()]
  await laptop.changeWords({ add: ["threa"] })
  await (
    await phone.learn("kubectl", "cube control")
  )()
  const undo = await phone.learn("Threa", "3S")
  const known = async () => {
    const { words, mishearings } = (await settings()).get()
    return { words, mishearings }
  }
  expect(await known()).toEqual({ words: ["Threa"], mishearings: [{ word: "Threa", heard: "3S" }] })
  await undo()
  expect(await known()).toEqual({ words: ["threa"], mishearings: [] })
  await phone.learn("Threa", null)
  expect(await known()).toEqual({ words: ["Threa"], mishearings: [] })

  for (const heard of ["a", "b", "a", "c", "d"]) await phone.learn("Threa", heard)
  // Someone who only spells it in another way keeps what it was heard as.
  await phone.changeWords({ add: ["THREA"] })
  const mishearings = ["d", "c", "a"].map((heard) => ({ word: "THREA", heard }))
  expect(await known()).toEqual({ words: ["THREA"], mishearings })
  await phone.changeWords({ add: Array.from({ length: 99 }, (_, i) => `word ${i}`) })
  expect(await phone.learn("Bo", "bow").catch(({ code }) => code)).toBe("too_many_words")
})

test("should learn a language that was heard in several takes, unless they removed it or said which ones they speak", async () => {
  const { settings } = await setUp()
  const [phone, laptop] = [await settings(), await settings()]
  const known = async () => {
    const { languages, onlyLanguages } = (await settings()).get()
    return [languages.toSorted(), onlyLanguages]
  }
  await phone.hearLanguages(["sv", "en"])
  await laptop.hearLanguages(["sv", "fr"])
  expect(await known()).toEqual([[], false])
  for (const device of [phone, laptop, phone]) await device.hearLanguages(["sv", "fr"])
  expect(await known()).toEqual([["fr", "sv"], false])

  await laptop.removeLanguage("fr")
  for (let i = 0; i < 3; i++) await phone.hearLanguages(["fr"])
  expect(await known()).toEqual([["sv"], false])

  const adding = laptop.addLanguage("en")
  expect(laptop.get()).toMatchObject({ languages: ["sv", "en"], onlyLanguages: true })
  await adding
  for (let i = 0; i < 3; i++) await laptop.hearLanguages(["de"])
  expect(await known()).toEqual([["en", "sv"], true])
  await laptop.removeLanguage("en")
  expect(await known()).toEqual([["sv"], false])
})

test("should keep snippets on every device, apart from what goes to the server with a take", async () => {
  const { settings } = await setUp()
  const [phone, laptop] = [await settings(), await settings()]
  const mail = { phrase: "my email address", text: "anna@example.com" }
  const home = { phrase: "my address", text: "Storgatan 1\nLund" }
  await phone.saveSnippet(mail)
  // The order is by time, in whole milliseconds.
  await Bun.sleep(2)
  await phone.saveSnippet(home)
  await laptop.saveSnippet({ phrase: "My Email address", text: "bo@example.com" })
  await laptop.saveSnippet({ ...mail, phrase: "my email" }, "my email address")
  const renamed = { phrase: "my email", text: "anna@example.com" }
  expect(laptop.getSnippets()).toMatchObject([renamed, home])
  const other = await settings()
  expect(other.getSnippets()).toMatchObject([renamed, home])
  expect(JSON.stringify(other.get())).not.toContain("anna@")

  const removing = other.removeSnippet("my email")
  expect(other.getSnippets()).toMatchObject([home])
  await removing
  expect((await settings()).getSnippets()).toMatchObject([home])
})

test("should put a change back that can't be saved, and refuse more words than there is room for", async () => {
  const { server, settings } = await setUp()
  const live = await settings()
  const many = (count: number) => Array.from({ length: count }, (_, i) => `word ${i}`)
  await live.changeWords({ add: many(100) })
  const refused = live.changeWords({ add: ["one more"] })
  expect(live.get().words).toContain("one more")
  expect(await refused.catch(({ code }) => code)).toBe("too_many_words")
  expect(live.get().words).toEqual(many(100))
  await live.changeWords({ add: ["one more"], remove: ["WORD 0"] })
  expect((await settings()).get().words).toEqual([...many(100).slice(1), "one more"])

  await server.stop()
  const failed = live.change({ cleanupLevel: "off" })
  expect(live.get().cleanupLevel).toBe("off")
  expect(await failed.catch(({ code }) => code)).toBe("unreachable")
  expect(live.get().cleanupLevel).toBe("full")
})

test("should list a take that is saved while the list is loading, and never a deleted one again", async () => {
  const { api, record } = await setUp()
  const first = await record()
  let opened = () => {}
  const hold = new Promise<void>((done) => (opened = done))
  const pages = new TakePages(api, async (sealed) => {
    await hold
    return open(sealed)
  })
  const loading = pages.loadMore()
  const second = await record()
  const third = await record()
  const { recordings } = await api.recordingPage(2, null)
  const receiving = pages.receive(recordings)
  pages.forget(second)
  opened()
  await Promise.all([loading, receiving])
  expect(ids(pages)).toEqual([third, first])
})

test("should list an older take as it is now when it changes while its page is loading", async () => {
  const { api, record } = await setUp()
  const old = await record()
  for (let i = 0; i < 50; i++) await record()
  const pages = new TakePages(api, open)
  await pages.loadMore()
  expect(ids(pages)).not.toContain(old)

  const { recordings } = await api.recordingPage(100, null)
  const before = recordings.find(({ id }) => id === old)!
  const now = { ...before, number: before.number + 100 }
  const loading = pages.loadMore()
  await pages.receive([now])
  await loading
  expect(pages.getState().takes.at(-1)).toMatchObject({ id: old, number: now.number })
  // So many takes need longer than the default on a busy machine.
}, 20_000)

test("should keep the words that were saved when another one of the same change wasn't", async () => {
  const { api, load } = await setUp()
  const { writePiece } = api
  let writes = 0
  api.writePiece = async (...args) => {
    if (++writes === 1) throw new ApiRequestError(null, "unreachable", "Gone")
    await Bun.sleep(20)
    return writePiece.apply(api, args)
  }
  const { settings } = await load(api)
  const saving = settings.changeWords({ add: ["Anna", "Bo"] })
  expect(await saving.catch(({ code }) => code)).toBe("unreachable")
  expect(settings.get().words).toHaveLength(1)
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

test("should put the new text in the place of the old one for every device only once someone chose it", async () => {
  const { record, load, api, settings } = await setUp()
  const id = await record()
  const [here, there] = [await load(api), await load(api)]
  await Promise.all([here.takes.loadMore(), there.takes.loadMore()])
  const stop = there.listen()
  const { runs, takes } = here
  const textOf = (pages: TakePages) => pages.getState().takes[0]!.opened!.text
  const take = takes.getState().takes[0]!.opened!
  const writes =
    (text: string, raw = text): WriteAgain =>
    async () => ({ text, raw, cleanup: "cleaned", own: false })

  expect(await runs.start(take, writes(take.text))).toBe("same")
  expect(await runs.start(take, writes(""))).toBe("nothing")
  const failed = runs.start(take, async () => Promise.reject(new Error("no model")))
  expect(await failed.catch(({ message }) => message)).toBe("no model")
  expect(runs.getState().size).toBe(0)

  // Whoever stops it, or starts another one, isn't surprised by its text afterwards.
  const waits: WriteAgain = (_take, _settings, signal) =>
    new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
  const first = runs.start(take, waits)
  const second = runs.start(take, waits)
  expect(await first).toBe("stopped")
  expect(runs.getState().get(id)).toEqual({ state: "running" })
  runs.stop()
  expect(await second).toBe("stopped")
  expect(runs.getState().size).toBe(0)

  await (await settings()).change({ transcriptionModel: "soniox/stt-rt-v6" })
  await here.settings.change({ transcriptionModel: "soniox/stt-rt-v6" })
  expect(await runs.start(take, writes("Better.", "better"))).toBe("new")
  expect(textOf(takes)).toBe(take.text)
  const run = runs.getState().get(id)!
  if (run.state === "done") await runs.keep(take, run)
  expect(runs.getState().size).toBe(0)
  expect(textOf(takes)).toBe("Better.")
  await until(() => textOf(there.takes) === "Better.")
  expect(there.takes.getState().takes[0]!.opened).toMatchObject({
    raw: "better",
    transcriptionModel: "soniox/stt-rt-v6",
  })
  stop()
})

test("should count each word once, whichever device counts, and keep the count when a recording is gone", async () => {
  const { api, record, load, settings } = await setUp()
  const month = monthOf(Date.now())
  const first = await record(1, 2, 3)
  await record(4, 5)
  const [phone, laptop] = [await load(api), await load(api)]
  await Promise.all([phone.words.catchUp(), laptop.words.catchUp()])
  const saved = async () => (await settings()).getWordCount()!.months
  expect(await saved()).toEqual({ [month]: 5 })

  await phone.takes.loadMore()
  const take = phone.takes.getState().takes.find(({ id }) => id === first)!.opened!
  const text = "one two three four"
  await phone.runs.start(take, async () => ({ text, raw: text, cleanup: "cleaned", own: false }))
  const run = phone.runs.getState().get(first)!
  if (run.state === "done") await phone.runs.keep(take, run)
  await phone.deleteTake((await api.recordingPage(1)).recordings[0]!.id)
  await record(6)
  await laptop.words.catchUp()
  expect(await saved()).toEqual({ [month]: 6 })
  const timed = async () => (await settings()).getWordCount()!.timed
  const all = await timed()
  expect(all).toEqual({ [month]: { words: 6, ms: expect.any(Number) } })

  // As it was before Sooth told how much time that saved. The recording that is gone can't tell any more.
  await laptop.settings.saveWordCount((now) => ({ ...now!, timed: undefined }))
  await laptop.words.catchUp()
  expect(await saved()).toEqual({ [month]: 6 })
  expect((await timed())![month]!.words).toBe(5)
  expect((await timed())![month]!.ms).toBeLessThan(all![month]!.ms)
  // Nobody looks at it, so it waits for the next day.
  const stop = phone.listen()
  await record(7)
  await until(() => phone.takes.getState().takes.length === 3)
  expect(await saved()).toEqual({ [month]: 6 })
  stop()
})

test("should try instructions on the recordings that are pinned, and on the latest once those are gone", async () => {
  const { server, record, loadFrom, settings } = await setUp()
  const recorded: string[] = []
  for (let i = 0; i < 4; i++) recorded.push(await record())
  const live = await loadFrom(server.baseUrl)
  const tried = async () => {
    await live.tries.start({ cleanupInstructions: "Write like a pirate." })
    return live.tries.getState().tries.map(({ id }) => id)
  }
  const latest = recorded.toReversed().slice(0, 3)
  expect(await tried()).toEqual(latest)
  await live.settings.addExample(recorded[0]!)
  expect((await settings()).getExamples()).toEqual([recorded[0]!])
  expect(await tried()).toEqual([recorded[0]!])
  expect(server.openRouter.requests.at(-1)!.system).toContain("Write like a pirate.")

  // By a device that doesn't know about pins.
  await live.takes.remove(recorded[0]!)
  expect(await tried()).toEqual(latest)
  await until(() => live.settings.getExamples().length === 0)

  for (let i = 0; i < 5; i++) await live.settings.addExample(`take_${i}`)
  const refused = live.settings.addExample("take_5")
  expect(await refused.catch(({ code }) => code)).toBe("too_many_examples")
  expect(live.settings.getExamples()).toHaveLength(5)
})

test("should tell how much longer typing would have taken, for slow and fast typists", () => {
  const tell = (words: number, minutes: number) => {
    const month = monthOf(Date.now())
    const timed = { [month]: { words, ms: minutes * 60_000 } }
    return describeWordCount({ upTo: 1, countedAt: 0, months: { [month]: words }, timed }, false)
  }
  const said = (words: string, saved: string) => `You’ve said ${words} words. Not typing them saved you ${saved}.`
  expect(tell(10_000, 70)).toBe(said("10,000", "2 to 3½ hours"))
  expect(tell(2_000, 15)).toBe(said("2,000", "23 to 41 minutes"))
  expect(tell(4_000, 30)).toBe(said("4,000", "47 minutes to 1½ hours"))
  expect(tell(450, 7)).toBe(said("450", "2 to 6 minutes"))
  expect(tell(10_000_000, 500)).toBe(said("10,000,000", "3,197 to 4,621 hours"))
  expect(tell(1_000_000, 7_000)).toBe(said("1,000,000", "204 to 346 hours"))
  // Whoever takes their time may have been slower than someone who types well.
  expect(tell(400, 9)).toBe(said("400", "up to 2 minutes"))
  expect(tell(20, 0.2)).toBe("You’ve said 20 words.")
})
