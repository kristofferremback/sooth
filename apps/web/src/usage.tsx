import type { LiveAccount } from "@sooth/client/live-account"
import { count, duration, monthName, monthOf, monthPeriod } from "@sooth/client/time"
import { CLEANUP_MODELS, OWN_MODEL, TRANSCRIPTION_MODELS, type PersonUsage, type UsageLine } from "@sooth/protocol"
import { savedIn, TYPED_A_MINUTE, wordsIn } from "@sooth/client/word-count"
import { useEffect, useState, useSyncExternalStore } from "react"
import { useSession } from "./account"
import { Link, useLocation } from "./router"
import { Failure, Loading, Screen, useLoad } from "./ui"

const NAMES = new Map<string, string>([...TRANSCRIPTION_MODELS, ...CLEANUP_MODELS, OWN_MODEL].map(({ id, name }) => [id, name]))

const sum = (lines: UsageLine[], of: (line: UsageLine) => number) =>
  lines.reduce((total, line) => total + of(line), 0)

function money(usd: number): string {
  return usd > 0 && usd < 0.01 ? "under $0.01" : `$${usd.toFixed(2)}`
}

/** Of whoever is signed in, for as far as their devices have counted it. They go on now that someone looks. */
export function useWordCount(live: LiveAccount | null) {
  const count = useSyncExternalStore(live?.settings.subscribe ?? never, live?.settings.getWordCount ?? (() => null))
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
    live?.words.catchUp().catch(() => setFailed(true))
  }, [live])
  return { count, failed }
}
const never = () => () => {}

/** `live` is null without the recovery key. */
export function UsageScreen({ live }: { live: LiveAccount | null }) {
  const asked = useLocation().searchParams.get("month")
  const month = asked && /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : monthOf(Date.now())
  const { from, to } = monthPeriod(month)
  return (
    <Screen title={`Usage in ${monthName(from)}`}>
      <div className="inset tools">
        <Link className="tool" href={`/app/usage?month=${monthOf(from - 1)}`}>
          Earlier
        </Link>
        {to <= Date.now() && (
          <Link className="tool" href={`/app/usage?month=${monthOf(to)}`}>
            Later
          </Link>
        )}
      </div>
      <Month key={month} month={month} live={live} />
    </Screen>
  )
}

function Month({ month, live }: { month: string; live: LiveAccount | null }) {
  const { api, me } = useSession()
  const { from, to } = monthPeriod(month)
  const { count, failed } = useWordCount(live)
  const { data: people, error, reload } = useLoad(() => api.usage(from, to))
  if (error) {
    return (
      <div className="inset">
        <Failure error={error} retry={reload} />
      </div>
    )
  }
  // What only their own devices know comes with the rest.
  if (!people || (live && !count && !failed)) return <Loading />
  if (!people.length) return <p className="inset">Nothing was used this month.</p>
  const total = sum(
    people.flatMap(({ lines }) => lines),
    ({ costUsd }) => costUsd,
  )
  return (
    <>
      {people.length > 1 && <p className="inset">{money(total)} in all.</p>}
      {people.map((person) => (
        <Person
          key={person.email ?? ""}
          {...person}
          words={count && person.email === me.email ? wordsIn(count, month) : null}
          saved={count && person.email === me.email ? savedIn(count, month) : null}
        />
      ))}
      <p className="inset quiet">
        Speech is counted at the provider’s list price, so it costs less on a plan with hours included.
      </p>
    </>
  )
}

/** Only their own devices know the `words`, and how much time those `saved`. */
function Person({ email, lines, words, saved }: PersonUsage & { words: string | null; saved: string | null }) {
  const name = email ?? "Deleted accounts"
  const speech = lines.filter(({ kind }) => kind === "speech")
  const recordings = count(
    sum(speech, ({ takes }) => takes),
    "recording",
  )
  const said = duration(sum(speech, ({ audioMs }) => audioMs))
  return (
    <section className="usage inset" aria-label={name}>
      <h2>{name}</h2>
      <p>{[recordings, said, words, money(sum(lines, ({ costUsd }) => costUsd))].filter(Boolean).join(", ")}</p>
      {saved && (
        <p className="quiet">
          Not typing them saved you {saved}, as people type {TYPED_A_MINUTE.phone} words a minute on a phone and{" "}
          {TYPED_A_MINUTE.computer} on a computer.
        </p>
      )}
      <ul className="rows">
        {lines.map(({ kind, model, audioMs, inputTokens, outputTokens, costUsd }) => (
          <li key={model}>
            <p>
              {NAMES.get(model) ?? model}
              <span className="about">
                {kind === "speech"
                  ? `Speech to text, ${duration(audioMs)}`
                  : `Tidy-up, ${(inputTokens + outputTokens).toLocaleString("en-GB")} tokens`}
              </span>
            </p>
            <span className="cost">{money(costUsd)}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
