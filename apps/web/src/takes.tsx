import { describeSearch, findInRecording } from "@sooth/client"
import type { LiveAccount } from "@sooth/client/live-account"
import type { Take } from "@sooth/client/take-pages"
import { day } from "@sooth/client/time"
import {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react"
import { SEARCH } from "./frame"
import { Icon } from "./icon"
import { Link } from "./router"
import { useRuns } from "./run-again"
import { HeldTake, TakeRow } from "./take"
import {
  Failure,
  focusHeading,
  focusStone,
  keepInPlace,
  Loading,
  Screen,
  StoneFoot,
  useFocusStays,
  useNotice,
  useWide,
} from "./ui"

/** Newest first, like the takes. */
function byDay(takes: Take[]): [string, Take[]][] {
  const days = new Map<string, Take[]>()
  for (const take of takes) {
    const name = day(take.createdAt)
    const others = days.get(name)
    if (others) others.push(take)
    else days.set(name, [take])
  }
  return [...days]
}

export function Takes(props: { live: LiveAccount; privateKey: CryptoKey; empty: ReactNode }) {
  const { live, privateKey, empty } = props
  const pages = live.takes
  const { takes, status, error } = useSyncExternalStore(pages.subscribe, pages.getState)
  const { loadMore } = pages
  const { runs, start, stop, keep, drop } = useRuns(live.runs, privateKey)
  const [typed, setTyped] = useState("")
  const query = useDeferredValue(typed.trim())
  const say = useNotice()
  const wide = useWide()
  /** What someone put in the stone, or waits for. Otherwise it has the newest text. */
  const [chosenId, setChosenId] = useState<string | null>(() => [...runs.keys()][0] ?? null)

  useEffect(() => {
    if (status === "more" && query) void loadMore()
  }, [status, query])

  const field = useRef<HTMLInputElement>(null)
  // Here and not in the field, so that it comes after the page's heading takes the focus.
  useEffect(() => {
    if (location.pathname + location.hash !== SEARCH) return
    history.replaceState(null, "", "/")
    field.current?.focus()
  }, [])

  const newest = takes[0]
  const found = query ? takes.filter(({ opened }) => opened && findInRecording(opened, query)) : takes
  useEffect(() => {
    // What someone just said matters more, unless they wait for the one in the stone.
    setChosenId((id) => (id !== null && runs.has(id) ? id : null))
  }, [newest?.id, query])
  const chosen = takes.find(({ id }) => id === chosenId)
  // Without room for both, the stone makes way for what was found.
  const held = chosen ?? (!query ? newest : wide ? found[0] : undefined)
  const listed = !wide && !query && held === newest ? found.slice(1) : found

  const pressed = useRef<{ row: HTMLElement; top: number; byKey: boolean } | null>(null)
  const press = (id: string, { currentTarget: row, detail }: MouseEvent<HTMLElement>) => {
    pressed.current = { row, top: row.getBoundingClientRect().top, byKey: detail === 0 }
    setChosenId(id === chosenId || (id === newest?.id && !query) ? null : id)
  }
  // The stone is as high as its text, and the row under the finger stays there when that changes.
  useLayoutEffect(() => {
    if (!pressed.current) return
    const { row, top, byKey } = pressed.current
    pressed.current = null
    keepInPlace(row, top)
    // It comes after the whole list.
    if (byKey) focusStone()
  }, [chosenId])
  useFocusStays()

  if (status === "all" && !takes.length) return empty
  return (
    <Screen
      title="History"
      hideTitle
      beside
      stone={
        held ? (
          <HeldTake
            key={held.id}
            take={held}
            run={runs.get(held.id)}
            start={(take) => {
              setChosenId(held.id)
              void start(take)
            }}
            stop={stop}
            keep={keep}
            drop={() => drop(held.id)}
            remove={async () => {
              await pages.remove(held.id)
              setChosenId((id) => (id === held.id ? null : id))
              say({ text: "Deleted", unseen: true })
              focusHeading()
            }}
          />
        ) : query ? null : (
          <StoneFoot chewing={status !== "failed"} />
        )
      }
    >
      <Search field={field} typed={typed} type={setTyped} />
      {query && (
        <p className="inset small" role="status">
          {describeSearch(found.length, takes.length, status)}
        </p>
      )}
      {byDay(listed).map(([name, takes]) => (
        <section key={name} aria-label={name}>
          <h2 className="day inset">{name}</h2>
          <div className="lines-up">
            {takes.map((take) => (
              <TakeRow
                key={take.id}
                take={take}
                query={query}
                held={take === held}
                run={runs.get(take.id)}
                press={(event) => press(take.id, event)}
              />
            ))}
          </div>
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

/** In a narrow window it is a button beside the navigation, and covers that when it is used. */
function Search(props: { field: RefObject<HTMLInputElement | null>; typed: string; type: (text: string) => void }) {
  const { field, typed, type } = props
  return (
    <search className="search">
      <Icon name="search" size={22} />
      <input
        ref={field}
        type="search"
        aria-label="Search what you’ve said"
        placeholder="Search"
        value={typed}
        onChange={(event) => type(event.target.value)}
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="search"
      />
      {typed && (
        <button
          className="tool only-icon"
          aria-label="Stop searching"
          onClick={() => {
            type("")
            focusHeading()
          }}
        >
          <Icon name="close" size={20} />
        </button>
      )}
    </search>
  )
}

function End({ onNear }: { onNear: () => void }) {
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => entry!.isIntersecting && onNear(), {
      root: end.current!.closest(".sheet"),
      rootMargin: "800px",
    })
    observer.observe(end.current!)
    return () => observer.disconnect()
  }, [])
  return <div ref={end} />
}

export function NoTakes() {
  return (
    <Screen
      title="What you say will show up here"
      stone={
        <>
          <div className="texts">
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
          <StoneFoot />
        </>
      }
    />
  )
}
