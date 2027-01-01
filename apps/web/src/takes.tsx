import { describeSearch, fillIn, findInRecording } from "@sooth/client"
import type { LiveAccount } from "@sooth/client/live-account"
import type { Take } from "@sooth/client/take-pages"
import { day } from "@sooth/client/time"
import {
  useDeferredValue,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react"
import { SEARCH } from "./frame"
import { Icon } from "./icon"
import { Pin } from "./tries"
import { Link } from "./router"
import { useRuns } from "./run-again"
import { HeldRow, Held, useWide } from "./one-stone"
import { leaveHeld } from "./row"
import { HeldTake, TakeRow, type TakeRowProps } from "./take"
import { Failure, focusHeading, focusHeld, ListScreen, Loading, StoneFoot, Title, useNotice } from "./ui"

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
  const snippets = useSyncExternalStore(live.settings.subscribe, live.settings.getSnippets)
  const fill = (text: string) => fillIn(text, snippets)
  const { runs, start, stop, keep, drop } = useRuns(live, privateKey)
  const [typed, setTyped] = useState("")
  const query = useDeferredValue(typed.trim())
  const say = useNotice()
  const wide = useWide()
  /** What someone opened, or waits for. */
  const [chosenId, setChosenId] = useState<string | null>(() => [...runs.keys()][0] ?? null)

  useEffect(() => {
    if (status === "more" && query) void loadMore()
  }, [status, query])

  const field = useRef<HTMLInputElement>(null)
  // Here and not in the field, so that it comes after the page's heading takes the focus.
  useEffect(() => {
    if (location.pathname + location.hash !== SEARCH) return
    history.replaceState(null, "", "/app")
    field.current?.focus()
  }, [])

  const newest = takes[0]
  const found = query
    ? takes.filter(({ opened }) => opened && findInRecording({ raw: opened.raw, text: fill(opened.text) }, query))
    : takes
  useEffect(() => {
    // What someone just said matters more, unless they wait for the one that the stone holds.
    if (wide) setChosenId((id) => (id !== null && runs.has(id) ? id : null))
    // As they type, since the search can be done only after they chose one with the arrows.
  }, [newest?.id, typed])
  // Beside the list the stone always holds a text. In the list it is what someone opened.
  const held = found.find(({ id }) => id === chosenId) ?? (wide ? found[0] : undefined)

  const press = (id: string, { detail }: MouseEvent<HTMLElement>) => {
    // The second click of a double one can be on what moved there.
    if (detail > 1) return
    // The arrows chose it already.
    if (wide && detail === 0 && id === held?.id) return focusHeld()
    byKey.current = wide && detail === 0
    setChosenId(!wide && id === chosenId ? null : id)
  }
  const byKey = useRef(false)
  // Beside the list it comes after all of it.
  useEffect(() => {
    if (byKey.current) focusHeld()
    byKey.current = false
  }, [chosenId])
  // In some browsers it returns a promise, which is no way to clean up an effect.
  useEffect(() => void document.querySelector(".entry .on")?.scrollIntoView({ block: "nearest" }), [wide])
  useEffect(() => {
    const keyed = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
      const { target } = event
      const inSearch = target === field.current
      if (event.key === "/" && !(target as Element).matches("input, textarea")) {
        event.preventDefault()
        field.current?.focus()
      } else if (event.key === "Escape" && inSearch && typed) {
        setTyped("")
      } else if (event.key === "Escape" && !wide && held) {
        close()
      } else if (wide && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        // Elsewhere the arrows scroll.
        if (!inSearch && target !== document.body && !(target as Element).matches("h1, .take")) return
        const rows = [...document.querySelectorAll<HTMLElement>(".take")]
        const focused = rows.indexOf(target as HTMLElement)
        const at = focused < 0 ? rows.findIndex((row) => row.ariaPressed === "true") : focused
        const row = rows[inSearch ? 0 : at + (event.key === "ArrowDown" ? 1 : -1)]
        if (!row) return
        event.preventDefault()
        row.focus()
        setChosenId(row.closest<HTMLElement>(".entry")!.dataset.id!)
      }
    }
    document.addEventListener("keydown", keyed)
    return () => document.removeEventListener("keydown", keyed)
  }, [wide, typed, held])

  const close = () => {
    leaveHeld({ current: document.querySelector<HTMLElement>(".take.on") })
    setChosenId(null)
  }

  if (status === "all" && !takes.length) return empty
  const inStone = held && (
    <HeldTake
      take={held}
      close={wide ? undefined : close}
      run={runs.get(held.id)}
      fill={fill}
      pin={<Pin id={held.id} settings={live.settings} />}
      start={(take) => {
        setChosenId(held.id)
        void start(take)
      }}
      stop={stop}
      keep={keep}
      drop={() => drop(held.id)}
      remove={async () => {
        await live.deleteTake(held.id)
        setChosenId((id) => (id === held.id ? null : id))
        say({ text: "Deleted", unseen: true })
        focusHeading()
      }}
    />
  )
  return (
    <ListScreen title="History" top={<Search field={field} typed={typed} type={setTyped} />}>
      {query && (
        <p className="small" role="status">
          {describeSearch(found.length, takes.length, status)}
        </p>
      )}
      {byDay(found).map(([name, takes]) => (
        <section key={name} aria-label={name}>
          <h2 className="day">{name}</h2>
          {takes.map((take) => (
            <Entry
              key={take.id}
              take={take}
              query={query}
              opens={!wide}
              held={take === held}
              run={runs.get(take.id)}
              fill={fill}
              press={(event) => press(take.id, event)}
              close={wide ? undefined : close}
            >
              {inStone}
            </Entry>
          ))}
        </section>
      ))}
      {status === "loading" && <Loading />}
      {status === "failed" && <Failure error={error} retry={loadMore} />}
      {status === "more" && !query && <End onNear={loadMore} />}
    </ListScreen>
  )
}

function Entry({ close, children, ...props }: TakeRowProps & { close: (() => void) | undefined; children: ReactNode }) {
  const { take, held, opens } = props
  const row = useRef<HTMLButtonElement>(null)
  return (
    <div className="entry" data-id={take.id}>
      <TakeRow row={row} {...props} />
      {held && (
        <HeldRow row={row} label="In the stone" close={close} tapCloses takesFocus={opens}>
          {children}
        </HeldRow>
      )}
    </div>
  )
}

/** In a narrow window it is a button beside the dock, and grows over that, up to the stone, when it is used. */
function Search(props: { field: RefObject<HTMLInputElement | null>; typed: string; type: (text: string) => void }) {
  const { field, typed, type } = props
  return (
    <search className="search">
      <Icon name="search" />
      <input
        ref={field}
        type="search"
        dir="auto"
        aria-label="Search what you’ve said"
        aria-keyshortcuts="/"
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
      root: end.current!.closest(".list"),
      rootMargin: "800px",
    })
    observer.observe(end.current!)
    return () => observer.disconnect()
  }, [])
  return <div ref={end} />
}

/** Before there is anything, the stone holds how to begin. */
export function Beginning({ children }: { children: ReactNode }) {
  return (
    <main className="alone">
      <Held>
        <Title>What you say will show up here</Title>
        <div className="texts">{children}</div>
        <StoneFoot />
      </Held>
    </main>
  )
}

export function NoTakes() {
  return (
    <Beginning>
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
    </Beginning>
  )
}
