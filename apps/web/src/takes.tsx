import { describeSearch, findInRecording } from "@sooth/client"
import type { LiveAccount } from "@sooth/client/live-account"
import { day } from "@sooth/client/time"
import { useDeferredValue, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { Icon } from "./icon"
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

  if (status === "all" && !takes.length) return empty
  return (
    <Screen title="History" hideTitle>
      <label className="search inset">
        <Icon name="search" />
        <input
          ref={search}
          type="search"
          aria-label="Search what you’ve said"
          placeholder="Search"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      {query && (
        <p className="inset quiet" role="status">
          {describeSearch(found.length, takes.length, status)}
        </p>
      )}
      {/* One flat list, so that a take stays as it is when a newer one takes its place at the top. */}
      {found.flatMap((take, i) => {
        const name = day(take.createdAt)
        const startsDay = take !== newest && name !== day(found[i - 1]?.createdAt ?? Date.now())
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
    <Screen title="What you say will show up here">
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
