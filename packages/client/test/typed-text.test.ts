import { expect, test } from "bun:test"
import { TypedText, type Field } from "../src/typed-text"

// TypedTextTest.kt has the same cases.

const SAID = "Can you post it in 3S? The door is open."
const field = (text: string): Field => {
  const [before = "", after = ""] = text.split("|")
  return { before, after }
}

/** What was found after each look, and when the text was gone. The looks are half a second apart. */
function follow(said: string, ...looks: string[]) {
  const [first, ...others] = looks
  const text = TypedText.find(said, field(first!))
  if (!text) return null
  const found: string[] = []
  for (const [i, look] of others.entries()) {
    const done = text.look(field(look), i * 500)
    for (const { heard, written } of done ?? text.left()) found.push(`${heard} > ${written}`)
    if (!done) return found
  }
  return found
}
const times = (count: number, look: string) => Array.from({ length: count }, () => look)

test("should find a word that was put in the place of another, once", () => {
  const changed = times(9, "Can you post it in Threa? The door| is open.")
  expect(follow(SAID, `${SAID}|`, ...changed)).toEqual(["3S > Threa"])
  // With other text around it, and as several words.
  const old = ["Hello Bo. ", " Bye for now."]
  const said = "Ask cube control first."
  expect(follow(said, `${old[0]}${said}|${old[1]}`, ...times(5, `${old[0]}Ask kubectl first.| ${old[1]}`))).toEqual([
    "cube control > kubectl",
  ])
  // Behind the full stop, the word is done.
  for (const after of [".|", "\n|"]) {
    expect(follow("Post it in 3S.", "Post it in 3S.|", ...times(5, `Post it in Threa${after}`))).toEqual(["3S > Threa"])
  }
})

test("should wait for a word that is still being written, unless the text is sent", () => {
  const writing = ["Can you post it in |? The door is open.", ...times(9, "Can you post it in Thr|? The door is open.")]
  expect(follow(SAID, `${SAID}|`, ...writing)).toEqual([])
  const written = times(2, "Can you post it in Threa|? The door is open.")
  expect(follow(SAID, `${SAID}|`, ...writing, ...written, "|")).toEqual(["3S > Threa"])
  // Too fast to know that it was the whole word.
  expect(follow(SAID, `${SAID}|`, ...writing, written[0]!, "|")).toEqual([])
})

test("should leave out what isn't a few words in the place of others", () => {
  const after = (look: string) => follow(SAID, `${SAID}|`, ...times(9, look))
  expect(after(`${SAID} See you there.|`)).toEqual([])
  expect(after("Can you post it in 3S! The door is open.|")).toEqual([])
  expect(after("Can you post it? The door is open.|")).toEqual([])
  expect(after("Can you post it wherever you think that people will see it? The door is open.|")).toEqual([])
  expect(after("Something else that someone wrote.|")).toEqual([])
  const old = "I like tea."
  expect(follow(SAID, `${old} ${SAID}|`, ...times(9, `I like coffee. ${SAID}|`))).toEqual([])
})

test("should never find anything in what is written around the text", () => {
  const around = (...looks: string[]) =>
    follow(SAID, `Meet me at the sound. ${SAID}| Bring the sound with you.`, ...looks.flatMap((look) => times(5, look)))
  expect(around(`Meet me at the stone|. ${SAID} Bring the sound with you.`)).toEqual([])
  expect(around(`Meet me at the sound. ${SAID} Bring the stone| with you.`)).toEqual([])
  expect(around(`Meet Threa|. ${SAID} Bring Threa.`)).toEqual([])
  expect(around(`Meet me at the sound. Well, ${SAID}| Bring the sound with you.`)).toEqual([])
  expect(around(`${SAID}| Bring the sound with you.`, `${SAID} Threa|`, `Threa ${SAID}|`)).toEqual([])
  // An app that makes something else of the bullets has fewer words than were typed.
  const list = "We need:\n- milk\n- eggs\n- fresh bread"
  const shown = "We need:\nmilk\neggs\nfresh bread"
  const changed = times(5, `My pin - it is 9921 thanks|\n${shown}`)
  expect(follow(list, `My pin - it is 4417 thanks\n${shown}|`, ...changed)).toEqual([])
  // Only so much of a long text is read, and what that is moves along with the cursor.
  const long = Array.from({ length: 700 }, (_, i) => `word${i}`).join(" ")
  const read = (at: number) => `${long.slice(Math.max(0, at - 2_000), at)}|${long.slice(at, at + 2_000)}`
  for (let at = 1; at < 40; at++)
    expect(follow(long, read(long.length), ...times(5, read(long.length - at)))).toEqual([])
  const more = " and then some more of it".repeat(100)
  expect(
    follow("Post it to Bo today.", `Post it to Bo today.|${more}`, ...times(5, `Post it to| Bo today.${more}`)),
  ).toEqual([])
  // Nor right behind or in front of the word that they correct.
  for (const more of [" Bye now.|", " Bye now, and see you there|", " and more|", "\nBye|"]) {
    expect(follow("Post it in 3S.", "Post it in 3S.|", ...times(5, `Post it in Threa.${more}`))).toEqual(["3S > Threa"])
    expect(follow("Post it in 3S", "Post it in 3S|", ...times(5, `Post it in Threa${more}`))).toEqual(["3S > Threa"])
  }
  for (const more of ["Hello there.", "Hello. So"]) {
    expect(follow("3S is down.", "Hello. 3S is down.|", ...times(5, `${more} Threa is down.|`))).toEqual(["3S > Threa"])
  }
  // Not even together with one in the text.
  expect(around("Meet Bo. Can you post it in Threa? The door is open. Bring| tea.")).toEqual(["3S > Threa"])
})

test("should not follow a text that isn't there", () => {
  expect(TypedText.find(SAID, field("|"))).toBeNull()
  expect(TypedText.find(SAID, field("Something else that someone wrote.|"))).toBeNull()
  expect(TypedText.find("Yes.", field("Yes.|"))).not.toBeNull()
})

test("should give the sentence that Sooth typed, and nothing from around it", () => {
  const text = TypedText.find(SAID, field(`my secret ${SAID}|more of it`))!
  const changed = field("my secret Can you post it in Threa? The door is open.|more of it")
  text.look(changed, 0)
  expect(text.look(changed, 2_000)).toEqual([{ heard: "3S", written: "Threa", sentence: "Can you post it in Threa?" }])
})

test("should find a word in a sentence without spaces", () => {
  const said = "明日スリアで会議をします。"
  expect(follow(said, `${said}|`, ...times(5, "明日Threaで会議を|します。"))).toEqual(["スリア > Threa"])
})
