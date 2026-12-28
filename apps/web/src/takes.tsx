import { findInRecording, openRecording, type OpenedRecording } from "@sooth/client"
import type { RecordingSummary } from "@sooth/protocol"
import { useDeferredValue, useEffect, useRef, useState } from "react"
import { useAccount } from "./app"
import { TakeView } from "./take"
import { day } from "./time"
import { Failure, Loading, Screen, useNotice } from "./ui"

const PAGE_SIZE = 50

/** `opened` is null when the key doesn't open it. */
export type Take = Pick<RecordingSummary, "id" | "createdAt" | "durationMs"> & { opened: OpenedRecording | null }

/** Runs when someone comes back to this window, perhaps from the app they were talking to. */
function useReturn(returned: () => void) {
  useEffect(() => {
    const visible = () => document.visibilityState === "visible" && returned()
    window.addEventListener("focus", returned)
    document.addEventListener("visibilitychange", visible)
    return () => {
      window.removeEventListener("focus", returned)
      document.removeEventListener("visibilitychange", visible)
    }
  })
}

function useTakes(privateKey: CryptoKey) {
  const { api, me } = useAccount()
  const [takes, setTakes] = useState<Take[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [status, setStatus] = useState<"more" | "loading" | "all" | "failed">("more")
  const [error, setError] = useState<unknown>()

  const openTake = async (sealed: RecordingSummary): Promise<Take> => {
    const { id, createdAt, durationMs } = sealed
    const opened = await openRecording(privateKey, me.id, sealed).catch(() => null)
    return { id, createdAt, durationMs, opened }
  }
  const loadNew = async () => {
    const known = new Set(takes.map(({ id }) => id))
    const added: Take[] = []
    for await (const sealed of api.recordings(PAGE_SIZE)) {
      if (known.has(sealed.id)) break
      added.push(await openTake(sealed))
    }
    // Two returns in a row can find the same ones.
    setTakes((takes) => [...added.filter(({ id }) => !takes.some((take) => take.id === id)), ...takes])
  }
  useReturn(() => {
    // Nobody asked for this, so when it fails the list stays as it is until the next return.
    if (status === "all" || (status === "more" && takes.length)) loadNew().catch(() => {})
  })

  return {
    takes,
    status,
    error,
    async loadMore() {
      setStatus("loading")
      try {
        const page = await api.recordingPage(PAGE_SIZE, next)
        const opened = await Promise.all(page.recordings.map(openTake))
        setTakes((takes) => [...takes, ...opened])
        setNext(page.next)
        setStatus(page.next ? "more" : "all")
      } catch (error) {
        setError(error)
        setStatus("failed")
      }
    },
    async remove(id: string) {
      await api.deleteRecording(id)
      setTakes((takes) => takes.filter((take) => take.id !== id))
    },
  }
}

export function Takes({ privateKey }: { privateKey: CryptoKey }) {
  const { takes, status, error, loadMore, remove } = useTakes(privateKey)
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
  const view = (take: Take, isNewest = false) => (
    <TakeView
      key={take.id}
      take={take}
      privateKey={privateKey}
      query={query}
      newest={isNewest}
      remove={async () => {
        await remove(take.id)
        say({ text: "Deleted" })
        search.current?.focus({ preventScroll: true })
      }}
    />
  )

  if (status === "all" && !takes.length) return <NoTakes />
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
          {summarize(found.length, takes.length, status === "all")}
        </p>
      )}
      {newest && view(newest, true)}
      {[...Map.groupBy(older, (take) => day(take.createdAt))].map(([day, takes]) => (
        <section key={day} aria-label={day}>
          <h2 className="inset">{day}</h2>
          {takes.map((take) => view(take))}
        </section>
      ))}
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

function summarize(found: number, searched: number, done: boolean): string {
  const takes = (n: number) => `${n} ${n === 1 ? "take" : "takes"}`
  if (!done) return `${takes(found)} found. Still searching, ${searched} so far.`
  return found ? `${takes(found)} found` : "Nothing found. Try fewer or other words."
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

function NoTakes() {
  return (
    <Screen title="Your takes will show up here">
      <div className="inset">
        <p>Make the first one from a terminal, with the sooth command installed:</p>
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
