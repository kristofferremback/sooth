import { describeSearch, findInRecording } from "@sooth/client"
import type { LiveAccount } from "@sooth/client/live-account"
import { day } from "@sooth/client/time"
import { useDeferredValue, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { Link } from "./router"
import { useRuns } from "./run-again"
import { TakeView } from "./take"
import { Failure, Loading, Screen, useNotice } from "./ui"

export function Takes(props: { live: LiveAccount; privateKey: CryptoKey; empty: ReactNode }) {
  const { live, privateKey, empty } = props
  const pages = live.takes
  const { takes, status, error } = useSyncExternalStore(pages.subscribe, pages.getState)
  const { loadMore } = pages
  const { runs, ...run } = useRuns(live.runs, privateKey)
  const [typed, setTyped] = useState("")
  const query = useDeferredValue(typed.trim())
  const say = useNotice()
  const search = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (status === "more" && query) void loadMore()
  }, [status, query])

  const found = query ? takes.filter(({ opened }) => opened && findInRecording(opened, query)) : takes
  const newest = query ? undefined : found[0]
  const older = newest ? found.slice(1) : found

  if (status === "all" && !takes.length) return empty
  return (
    <Screen title="Takes" hideTitle>
      <input
        ref={search}
        className="search inset"
        type="search"
        aria-label="Search what you’ve said"
        placeholder="Search what you’ve said"
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        autoComplete="off"
        spellCheck={false}
      />
      {query && (
        <p className="inset quiet" role="status">
          {describeSearch(found.length, takes.length, status)}
        </p>
      )}
      {/* One flat list, so that a take stays as it is when a newer one takes its place at the top. */}
      {found.flatMap((take, i) => {
        const at = newest ? i - 1 : i
        const name = day(take.createdAt)
        const startsDay = at === 0 || (at > 0 && day(older[at - 1]!.createdAt) !== name)
        return [
          startsDay && (
            <h2 key={name} className="day inset">
              {name}
            </h2>
          ),
          <TakeView
            key={take.id}
            take={take}
            run={runs.get(take.id)}
            {...run}
            query={query}
            newest={take === newest}
            remove={async () => {
              await pages.remove(take.id)
              say({ text: "Deleted" })
              search.current?.focus({ preventScroll: true })
            }}
          />,
        ]
      })}
      {status === "loading" && <Loading />}
      {status === "failed" && (
        <div className="inset">
          <Failure error={error} retry={loadMore} />
        </div>
      )}
      {status === "more" && !query && <End onNear={loadMore} />}
    </Screen>
  )
}

function End({ onNear }: { onNear: () => void }) {
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => entry!.isIntersecting && onNear(), { rootMargin: "800px" })
    observer.observe(end.current!)
    return () => observer.disconnect()
  }, [])
  return <div ref={end} />
}

export function NoTakes() {
  return (
    <Screen title="Your takes will show up here">
      <div className="inset">
        <p>
          <Link href="/download">Get Sooth for your computer</Link>, or tap the Sooth bubble on your phone and talk.
        </p>
        <p>From a terminal, with the sooth command installed:</p>
        <ol className="steps">
          <li>
            Connect it with <b>sooth login --server {location.origin}</b>
          </li>
          <li>Record yourself talking, on your phone or computer</li>
          <li>
            Give it the recording with <b>sooth transcribe memo.m4a</b>
          </li>
        </ol>
      </div>
    </Screen>
  )
}
