/**
 * A backend for one Kotlin test, which says over HTTP what should go wrong and asks what the server has. Prints where
 * it is as one line of JSON, and stops when its stdin ends.
 */
import { toBase64 } from "@sooth/crypto"
import { TestGateway } from "../../gateway/test/test-gateway"
import { completion, newTakeId, speak } from "../../server/test/test-server"
import { Backend } from "./backend"

const LESSON = "<meaning>A name.</meaning><word>Åsa</word>"
const backend = await Backend.start()
const { proxy, server, user } = backend
let release = () => {}
/** Someone's own models, which every device of the user finds in the settings from `connect` on. */
const gateway = new TestGateway()

const actions: Record<string, () => unknown> = {
  cut: () => proxy.cut(),
  refuse: () => (proxy.refuse = true),
  accept: () => (proxy.refuse = false),
  freeze: () => (proxy.freeze = true),
  thaw: () => (proxy.freeze = false),
  restart: () => server.restart(),
  hold: () => (release = backend.holdTexts()),
  release: () => release(),
  break: () => backend.breakProvider(),
  "no-model": () => backend.useModel(false),
  model: () => backend.useModel(true),
  "only-my-voice": () => backend.onlyMyVoice(),
  revoke: () => backend.revoke(),
  pair: async () => ({ token: await server.pairDevice(user.cookie) }),
  record: async () => {
    const takeId = newTakeId()
    const take = await server.openTake(user.token, { takeId })
    const audio = speak(1, 2)
    take.sendAudio(audio)
    take.send({ type: "finish", bytes: audio.length })
    await take.waitFor("saved")
    return (await server.request("GET", `/api/recordings/${takeId}`, user.token)).json()
  },
  recordings: () => backend.recordings(),
  diagnostics: () => server.logs.filter(({ event }) => event === "device_diagnostic").map(({ fields }) => fields),
  /** The words that the last take came with. */
  words: () => server.provider.urls.at(-1)!.searchParams.getAll("keyterm"),
  "other-words": async () => (await backend.settings()).changeWords({ add: ["Åsa"], remove: ["Threa"] }),
  /** Nothing is tidied up any more, so that the server itself marks its phrase. */
  snippet: async () => {
    const settings = await backend.settings()
    await settings.saveSnippet({ phrase: "zebra2", text: "Ada" })
    await settings.change({ cleanupLevel: "off" })
  },
  "speaks-english": async () => (await backend.settings()).addLanguage("en"),
  lesson: () => {
    server.openRouter.lesson = () => LESSON
    gateway.models.tidyUp = () => completion(LESSON)
  },
  mishearings: async () => (await backend.settings()).get().mishearings,
  connect: async () => (await backend.settings()).connectGateway(gateway.link("me")),
  meanwhile: async () => (await backend.settings()).changeGateway({ meanwhile: true }),
  "not-meanwhile": async () => (await backend.settings()).changeGateway({ meanwhile: false }),
  disconnect: async () => (await backend.settings()).disconnectGateway(),
  unlink: () => gateway.home.removeLink("me"),
  "gateway-away": () => gateway.stop(),
  "gateway-back": () => gateway.start(),
  heard: () => gateway.models.heard,
  status: () => ({ sessions: server.provider.urls.length, texts: server.openRouter.requests.length }),
}

const control = Bun.serve({
  port: 0,
  hostname: "localhost",
  fetch: async (req) => {
    const answer = await actions[new URL(req.url).pathname.slice(1)]!()
    return Response.json(typeof answer === "object" ? answer : null)
  },
})
console.log(
  JSON.stringify({
    origin: proxy.url,
    control: control.url.origin,
    email: backend.email,
    token: user.token,
    userId: user.id,
    publicKey: toBase64(user.identity.publicKey),
    recoveryKey: user.recoveryKey,
  }),
)
await Bun.stdin.text()
await gateway.close()
await backend.stop()
process.exit(0)
