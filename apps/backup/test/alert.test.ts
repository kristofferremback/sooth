import { expect, onTestFinished, test } from "bun:test"
import { runOrTell } from "../src/alert"

/** Runs a job that fails as often as `failures` says, at this minute of an hour. */
async function run(failures: (string | null)[], minute: number, { status = 200, longestMs = 1_000 } = {}) {
  const told: string[] = []
  const events: string[] = []
  const chat = Bun.serve({
    port: 0,
    async fetch(req) {
      told.push(((await req.json()) as { text: string }).text)
      return new Response("ok", { status })
    },
  })
  onTestFinished(() => chat.stop(true))
  let runs = 0
  const job = async () => {
    const code = failures[runs++]
    if (code === "hangs") await new Promise(() => {})
    if (code) throw Object.assign(new Error("private"), { code })
  }
  const worked = await runOrTell(job, {
    alertUrl: chat.url.href,
    log: (event) => void events.push(event),
    now: new Date(Date.UTC(2027, 0, 1, 12, minute)),
    waitMs: 0,
    longestMs,
  })
  return { worked, told, events, runs }
}

test("should tell when it fails twice in the first run of an hour", async () => {
  const { worked, told, events } = await run(["no_accounts", "no_accounts"], 1)
  expect(worked).toBe(false)
  expect(told).toHaveLength(1)
  expect(told[0]).toContain("The database has no accounts any more")
  expect(events).toEqual(["backup_failed", "backup_failed", "told"])
})

test("should tell the code of what it has no words for, and nothing else of the error", async () => {
  const { told } = await run(["ECONNREFUSED", "ECONNREFUSED"], 0)
  expect(told).toEqual(["*Sooth's backup isn't working.* It stopped with `ECONNREFUSED`."])
})

test("should tell when it hangs, without a second one beside it", async () => {
  const { told, runs } = await run(["hangs"], 0, { longestMs: 20 })
  expect(told[0]).toContain("It took too long.")
  expect(runs).toBe(1)
})

test("should keep quiet when it works, when trying again helps and in the rest of the hour", async () => {
  expect(await run([null], 1)).toMatchObject({ worked: true, told: [], runs: 1 })
  expect(await run(["ECONNREFUSED", null], 1)).toMatchObject({ worked: true, told: [], runs: 2 })
  expect(await run(["ECONNREFUSED"], 11)).toMatchObject({ worked: false, told: [], runs: 1 })
})

test("should log when nobody could be told", async () => {
  const { worked, events } = await run(["no_accounts", "no_accounts"], 1, { status: 404 })
  expect(worked).toBe(false)
  expect(events.at(-1)).toBe("telling_failed")
})
