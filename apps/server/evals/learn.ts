/**
 * Asks the real models what there is to learn from made-up changes, through the same code as the server:
 *
 *   OPENROUTER_API_KEY=… bun apps/server/evals/learn.ts [part of what was heard or written]
 */
import { CLEANUP_MODELS } from "@sooth/protocol"
import { findLesson, OPENROUTER_URL } from "../src/cleanup"

const TIMES = 4
const AT_ONCE = 24

/** What was heard, what someone made of it, their sentence, and what there is to learn. */
type Case = [heard: string, written: string, sentence: string, word: string | null]

const CASES: Case[] = [
  ["3S", "Threa", "Can you post the notes in Threa when you're done?", "Threa"],
  ["three uh", "Threa", "I sent it to you on Threa yesterday.", "Threa"],
  ["the 3S", "the Threa", "We should put it in the Threa channel.", "Threa"],
  ["cube control", "kubectl", "Run kubectl to see which ones are up.", "kubectl"],
  ["Jaw Thunberg", "Joar Tunberg", "Ask Joar Tunberg if the boat is free.", "Joar Tunberg"],
  ["wrestler", "Vässla", "Vi har lagt upp ritningarna i Vässla.", "Vässla"],
  ["zoo key", "Zukey", "The Zukey release is on Thursday.", "Zukey"],
  ["pie dantic", "Pydantic", "Is that checked by Pydantic or by us?", "Pydantic"],
  ["lit stream", "Litestream", "Litestream makes the backups.", "Litestream"],
  ["swan hilled", "Svanhild", "Svanhild tar med sig stegen.", "Svanhild"],
  ["pie test", "pytest", "Does pytest find all of them?", "pytest"],
  ["quill on", "Quillon", "Quillon wants the invoice before Friday.", "Quillon"],
  ["brew sen", "Brusén", "Jag frågade Brusén om saken.", "Brusén"],
  ["next loud", "Nextcloud", "It's in Nextcloud, under photos.", "Nextcloud"],
  ["o r p c", "oRPC", "Let's try oRPC for the new service.", "oRPC"],

  ["sound", "stone", "Can you make the stone look happy?", null],
  ["their", "there", "I left it over there.", null],
  ["for", "four", "There are four of them.", null],
  ["whether", "weather", "The weather is terrible.", null],
  ["cash", "cache", "Clear the cache first.", null],
  ["colonel", "kernel", "Which version of the kernel is it?", null],
  ["flower", "flour", "We're out of flour.", null],
  ["cute", "queue", "It's stuck in the queue.", null],
  ["good", "great", "That was a great dinner.", null],
  ["nine", "ten", "Let's meet at ten.", null],
  ["Tuesday", "Wednesday", "The meeting is on Wednesday.", null],
  ["John", "Anna", "I asked Anna about it.", null],
  ["walk", "walked", "We walked home.", null],
  ["really quite nice", "lovely", "The garden is lovely.", null],
  ["asap", "before lunch", "Send it before lunch.", null],
  ["test", "tests", "Can you run the tests?", null],
  ["dock", "dog", "The dog needs a walk.", null],
  ["hus", "mus", "Det sprang en mus över golvet.", null],
  ["stenen", "scenen", "Kan du flytta scenen lite åt vänster?", null],
  ["the", "The", "The house is red.", null],
  ["bored", "board", "Write it on the board.", null],
  ["Paris", "London", "We're going to London instead.", null],
  ["branch", "brunch", "Do you want to have brunch on Sunday?", null],
  // None of these is anything like the examples in the prompt.
  ["stone", "sound", "The sound is too loud.", null],
  ["Stone", "Sound", "Sound looks fine to me.", null],
  ["sound", "Stone", "Stone should be blue.", null],
  ["pebble", "pedal", "The left pedal is loose.", null],
  ["moss", "moose", "We saw a moose by the lake.", null],
  ["mussel", "muscle", "I pulled a muscle.", null],
  ["you big with us", "ubiquitous", "Phones are ubiquitous now.", null],
  ["quay", "key", "Where did you put the key?", null],
  ["sore dough", "sourdough", "I baked a sourdough this morning.", null],
  ["cough he", "coffee", "Do you want coffee?", null],
  ["merch", "merge", "You can merge it when it's green.", null],
  ["the ploy", "deploy", "Wait with the deploy until Monday.", null],
  ["re base", "rebase", "I have to rebase first.", null],
  ["back and", "backend", "It's a problem in the backend.", null],
  ["prompt", "prompts", "Which prompts did you change?", null],
  ["male", "mail", "Did you get my mail?", null],
  ["except", "accept", "I can't accept that.", null],
  ["affect", "effect", "It had no effect.", null],
  ["dessert", "desert", "They walked through the desert.", null],
  ["nine", "10", "Let's meet at 10.", null],
  ["Marcus", "Maria", "Maria has the key.", null],
  ["Emma", "Emily", "Did Emily answer?", null],
  ["Norway", "Finland", "The boat goes to Finland.", null],
  ["I think", "we should", "Then we should paint it red.", null],
  ["big", "huge", "It was a huge mistake.", null],
  ["cannot", "can't", "I can't find it.", null],
  ["set up", "setup", "The setup takes an hour.", null],
  ["ljud", "ljus", "Det är för starkt ljus här.", null],
  ["stolen", "stålet", "Vi behöver mäta stålet igen.", null],
  ["känner", "kärnor", "Datorn har åtta kärnor.", null],
  ["bilen", "Bilden", "Bilden är suddig.", null],
  ["ska", "borde", "Vi borde åka nu.", null],
  ["sten", "sken", "Månens sken var starkt.", null],
  ["merga", "mergea", "Du kan mergea den nu.", null],
  ["pusha", "pushar", "Jag pushar den i kväll.", null],
  ["refaktor era", "refaktorera", "Vi måste refaktorera det här.", null],
  ["cereal", "serial", "What's the serial number?", null],
  ["comet", "commit", "Look at the last commit.", null],
  ["loot", "lute", "She plays the lute.", null],
  ["Flask on", "Flaskan", "Flaskan är tom.", null],
  ["Sara", "Sofia", "Sofia is on her way.", null],
  ["Hund", "Hand", "Gib mir deine Hand.", null],
  ["type script", "typed", "I typed it wrong.", null],
  ["the sound", "the stone", "Move the stone to the left.", null],
  ["sound", "stone 2", "Look at stone 2.", null],
]

const apiKey = process.env.OPENROUTER_API_KEY
if (!apiKey) throw new Error("Set OPENROUTER_API_KEY")
let costUsd = 0
const service: Parameters<typeof findLesson>[0] = {
  url: OPENROUTER_URL,
  apiKey,
  allowed: () => true,
  meter: (use) => void (costUsd += "costUsd" in use ? use.costUsd : 0),
  log: () => {},
}

const only = process.argv[2] ?? ""
const cases = CASES.filter(([heard, written]) => heard.includes(only) || written.includes(only))
const runs = CLEANUP_MODELS.flatMap((model) => cases.map((one) => ({ model, one, answers: [] as (string | null)[] })))
const queue = runs.flatMap((run) => Array.from({ length: TIMES }, () => run))
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let run = queue.shift(); run; run = queue.shift()) {
      const [heard, written, sentence] = run.one
      const { word } = await findLesson(service, { heard, written, sentence, cleanupModel: run.model.id }, 30_000)
      run.answers.push(word)
    }
  }),
)
for (const { model, one, answers } of runs) {
  const [heard, written, , word] = one
  const wrong = answers.filter((answer) => answer !== word)
  const score = `${answers.length - wrong.length}/${answers.length}`
  console.log(`${wrong.length ? "✗" : "✓"} ${score} ${model.name}: ${heard} → ${written}`)
  for (const answer of new Set(wrong)) console.log(`      ${answer ?? "Nothing"}`)
}
console.log(`$${costUsd.toFixed(4)}`)
