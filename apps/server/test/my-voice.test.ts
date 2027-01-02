import { afterEach, expect, test } from "bun:test"
import { BYTES_PER_MS } from "@sooth/protocol"
import { PcmBuffer } from "../src/pcm"
import { MyVoice } from "../src/transcription/my-voice"
import type { SpokenWord } from "../src/transcription/session"
import { joinAudio, newTakeId, TestServer } from "./harness"
import { hum, LOUD, ONLY_MY_VOICE, QUIET, TwoVoices, WORD_MS } from "./two-voices"

const MUMBLED = 3_000
const SOFTER = 6_000

/** Says a sentence at a time, each with a pause after it, and shows what the user sees. */
class Room {
  finals: string[] = []
  partial = ""
  /** The provider's, each of which names voices anew. */
  session = 1
  changes = 0
  private readonly audio = new PcmBuffer()
  readonly voice = new MyVoice(this.audio, {
    partial: (text) => (this.partial = text),
    final: (text) => {
      this.finals.push(text)
      this.partial = ""
    },
    changed: (finals) => {
      this.finals = finals
      this.partial = ""
      this.changes++
    },
  })

  hear(text: string, height: number, voice: string | string[] | undefined): SpokenWord[] {
    const words = text.split(" ").map((word, i) => {
      const startMs = this.audio.length / BYTES_PER_MS
      this.audio.append(hum(height))
      const name = Array.isArray(voice) ? voice[i] : voice
      return { text: ` ${word}`, startMs, endMs: startMs + WORD_MS, voice: name && `${this.session}:${name}` }
    })
    this.audio.append(hum(0, 500))
    return words
  }

  say(text: string, height: number, voice?: string | string[]): void {
    this.voice.final(text, this.hear(text, height, voice))
  }
}

test("should take the TV's words back once the louder user talks, and leave out the rest of them", () => {
  const room = new Room()
  room.say("Good evening, this is the news.", QUIET, "1")
  expect(room.finals).toEqual(["Good evening, this is the news."])
  room.say("I moved the meeting to Thursday.", LOUD, "2")
  expect(room.finals).toEqual(["I moved the meeting to Thursday."])
  room.say("Snow has closed two roads.", QUIET, "1")
  room.voice.partial("And now", room.hear("And now", QUIET, "1"))
  expect(room.partial).toBe("")
  room.voice.partial("Bring", room.hear("Bring", LOUD, "2"))
  expect(room.partial).toBe("Bring")
  room.say("Bring two chairs.", LOUD, "2")
  expect(room.finals).toEqual(["I moved the meeting to Thursday.", "Bring two chairs."])
  expect(room.changes).toBe(1)
})

test("should go by how loud words are when the provider mixes voices up", () => {
  const room = new Room()
  room.say("I moved the meeting to Thursday.", LOUD, ["me", "tv", "tv", "me", "me", "tv"])
  room.say("Snow has closed two roads.", QUIET, "tv")
  room.say("Bring two green chairs.", LOUD, [])
  expect(room.finals).toEqual(["I moved the meeting to Thursday.", "Bring two green chairs."])
})

test("should keep what the user mumbles, and words that nobody can place", () => {
  const room = new Room()
  room.say("I moved the meeting to Thursday.", LOUD, "me")
  room.say("Or was it Friday?", MUMBLED, "me")
  room.say("Yes, I am sure it was Friday.", LOUD, "me")
  room.voice.final("No times here")
  expect(room.finals).toEqual([
    "I moved the meeting to Thursday.",
    "Or was it Friday?",
    "Yes, I am sure it was Friday.",
    "No times here",
  ])
  expect(room.changes).toBe(0)
})

test("should give someone their words back when two voices turn out to be one", () => {
  const room = new Room()
  room.say("I moved the meeting to Thursday.", LOUD, "me")
  room.say("Or was it Friday?", MUMBLED, "other")
  expect(room.finals).toEqual(["I moved the meeting to Thursday."])
  room.voice.sameVoice("1:other", "1:me")
  expect(room.finals).toEqual(["I moved the meeting to Thursday.", "Or was it Friday?"])
})

test("should keep the user's words when they talk softer after the provider started over", () => {
  const room = new Room()
  room.say("I moved the meeting to Thursday.", LOUD, "me")
  room.session = 2
  room.say("Then we bring two green chairs.", SOFTER, "1")
  room.say("Snow has closed two roads.", QUIET, "2")
  expect(room.finals).toEqual(["I moved the meeting to Thursday.", "Then we bring two green chairs."])
})

test("should leave the TV out however long the user is quiet", () => {
  const room = new Room()
  const mine = "I moved the meeting to Thursday, not to Friday, because two of us are away until then."
  room.say(mine, LOUD, "me")
  for (let i = 0; i < 80; i++) room.say("Snow has closed two roads in the north.", QUIET, "tv")
  expect(room.finals).toEqual([mine])
})

test("should wait for a draft to say where its words are", () => {
  const room = new Room()
  room.say("I moved the meeting to Thursday.", LOUD, "me")
  room.voice.partial("Snow")
  expect(room.partial).toBe("")
})

let provider: TwoVoices | undefined
afterEach(() => provider?.stop())

test("should type, tidy up and save only the user's words when they want that", async () => {
  provider = new TwoVoices()
  const server = new TestServer(provider.deps, provider.env)
  const user = await server.createUser()
  const pause = hum(0, 400)
  const talk = joinAudio(hum(QUIET, 300), pause, hum(LOUD, 300), pause, hum(QUIET, 200), pause, hum(LOUD), pause)
  const run = async (onlyMyVoice: boolean) => {
    const settings = { ...ONLY_MY_VOICE, onlyMyVoice }
    const take = await server.openTake(user.token, { takeId: newTakeId(), settings })
    take.sendAudio(talk)
    take.send({ type: "finish", bytes: talk.length })
    await take.waitFor("saved")
    return take
  }

  const mine = await run(true)
  expect(provider.openings[0]).toMatchObject({ enable_speaker_diarization: true })
  expect(mine.messages.filter(({ type }) => type === "final" || type === "changed")).toEqual([
    { type: "final", text: "tv1 tv2 tv3" },
    { type: "changed", settled: "mine4 mine5 mine6" },
    { type: "final", text: "mine9" },
  ])
  const raw = "mine4 mine5 mine6 mine9"
  expect(mine.find("result")).toEqual({
    type: "result",
    text: raw.toUpperCase(),
    raw,
    cleanup: "cleaned",
    languages: [],
  })
  expect(server.openRouter.requests.at(-1)!.transcript).toBe(raw)

  const everyone = await run(false)
  expect(provider.openings[1]).not.toHaveProperty("enable_speaker_diarization")
  expect(everyone.find("result")!.raw).toBe("tv1 tv2 tv3 mine4 mine5 mine6 tv7 tv8 mine9")
})
