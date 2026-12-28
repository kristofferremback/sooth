import { findInRecording, openRecording, type OpenedRecording } from "@sooth/client"
import { day } from "@sooth/client/time"
import type { RecordingSummary } from "@sooth/protocol"
import { useDeferredValue, useEffect, useRef, useState } from "react"
import { useAccount } from "./app"
import { TakeView } from "./take"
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

/** Newest first, like the server's pages. A take can be saved after a later one, so new ones go anywhere. */
function merge(takes: Take[], added: Take[]): Take[] {
  const byId = new Map([...takes, ...added].map((take) => [take.id, take]))
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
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
    let before: string | null = null
    let added: RecordingSummary[]
    do {
      const page = await api.recordingPage(PAGE_SIZE, before)
      added = page.recordings.filter(({ id }) => !known.has(id))
      const opened = await Promise.all(added.map(openTake))
      setTakes((takes) => merge(takes, opened))
      // A page with nothing known on it means that there may be more new ones after it.
      before = added.length === page.recordings.length ? page.next : null
    } while (before)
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
        setTakes((takes) => merge(takes, opened))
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
          {summarize(found.length, takes.length, status)}
        </p>
      )}
      {/* One flat list, so that a take plays on when a newer one takes its place at the top. */}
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
            privateKey={privateKey}
            query={query}
            newest={take === newest}
            remove={async () => {
              await remove(take.id)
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

function summarize(found: number, searched: number, status: ReturnType<typeof useTakes>["status"]): string {
  const takes = (n: number) => `${n} ${n === 1 ? "take" : "takes"}`
  if (status === "failed") return `${takes(found)} found in the ${searched} searched so far.`
  if (status !== "all") return `${takes(found)} found. Still searching, ${searched} so far.`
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
        <p>On your phone, tap the Sooth bubble and talk.</p>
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
