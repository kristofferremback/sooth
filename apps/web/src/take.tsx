import { excerpt, findInRecording } from "@sooth/client"
import type { Run } from "@sooth/client/runs"
import type { Take } from "@sooth/client/take-pages"
import { clock, day, duration } from "@sooth/client/time"
import type { OpenedRecording } from "@sooth/protocol"
import { useEffect, useId, useRef, useState } from "react"
import { RunView } from "./run-again"
import { SaidOrWritten } from "./said-or-written"
import { ConfirmButton, CopyButton, explain, useNotice } from "./ui"

/** Beyond this the newest take is set smaller, and folded until someone wants all of it. */
const LONG = 500
/** More than fits in the three lines of a closed take. */
const PREVIEW_LENGTH = 500

export function TakeView(props: {
  take: Take
  query: string
  newest: boolean
  run: Run | undefined
  start: (take: OpenedRecording) => void
  stop: () => void
  keep: (take: OpenedRecording, run: Run & { state: "done" }) => Promise<void>
  drop: (id: string) => void
  remove: () => Promise<void>
}) {
  const { take, query, newest, run, start, stop, keep, drop, remove } = props
  const { opened } = take
  const say = useNotice()
  const [isOpen, setOpen] = useState(false)
  const [version, setVersion] = useState<"new" | "old">("new")
  // Someone waits for what they asked for, also when a newer take has taken the place of this one.
  const open = isOpen || (!!run && !newest)
  const [said, setSaid] = useState(false)
  const textId = useId()
  const article = useRef<HTMLElement>(null)
  const toggle = () => {
    setOpen(!open)
    const match = !open && opened && query && findInRecording(opened, query)
    if (match) setSaid(match.voice === "said")
    // The button that was pressed is replaced, so the focus moves to the one that undoes it.
    requestAnimationFrame(() => {
      article.current!.querySelector<HTMLElement>("[aria-expanded]")?.focus({ preventScroll: true })
      // Closing a long one from its end would leave the page far below it.
      if (open) article.current!.scrollIntoView({ block: "nearest" })
    })
  }
  const state = run?.state
  const before = useRef(state)
  useEffect(() => {
    if (before.current === state) return
    before.current = state
    // The button that had the focus is gone.
    if (document.activeElement !== document.body) return
    article.current!.querySelector<HTMLElement>(state ? ".tools button" : ".again, [aria-expanded]")?.focus({ preventScroll: true })
  }, [state])
  const deleteButton = (
    <ConfirmButton
      label="Delete"
      question="Delete for good"
      action={() => remove().catch((error: unknown) => say({ text: explain(error), failed: true }))}
    />
  )

  const toggleButton = (
    <button className="tool" aria-expanded={open} aria-controls={textId} onClick={toggle}>
      {open ? (newest ? "Show less" : "Close") : "Show all"}
    </button>
  )

  const long = (opened?.text.length ?? 0) > LONG
  const full = open || newest
  const done = run?.state === "done" ? run : null
  const shown = done && version === "new" ? done.result : opened
  return (
    <article ref={article} className={`${newest ? "latest" : "take"}${long ? " long" : ""}${open ? " open" : ""}`}>
      <p className="when">
        {newest && day(take.createdAt) !== "Today" && <span>{day(take.createdAt)}</span>}
        <time dateTime={new Date(take.createdAt).toISOString()}>{clock(take.createdAt)}</time>
        {full && <span>{duration(take.durationMs)}</span>}
      </p>
      {!opened ? (
        <div>
          <p>This take can’t be opened with your key. It may be damaged.</p>
          <div className="tools">{deleteButton}</div>
        </div>
      ) : full && shown ? (
        <div>
          <div id={textId} className={newest && long && !open && !done ? "folded" : undefined}>
            <SaidOrWritten raw={shown.raw} text={shown.text} said={said && !done} />
          </div>
          {shown.cleanup === "failed" && (
            <p className="quiet">Tidying up didn’t work this time, so some of this is exactly as you said it.</p>
          )}
          <div
            className="tools"
            // Holding the key down would start and cancel in turns, as each button takes the place of the other.
            onKeyDown={(event) => event.repeat && event.key === "Enter" && event.preventDefault()}
          >
            {run && (
              <RunView
                run={run}
                version={version}
                choose={setVersion}
                stop={stop}
                use={() => keep(opened, done!)}
                drop={() => drop(take.id)}
              />
            )}
            <CopyButton
              className={newest && !done ? "primary" : "tool"}
              text={said && !done ? opened.raw : shown.text}
            />
            {!run && (
              <button
                className="tool again"
                onClick={() => {
                  setVersion("new")
                  start(opened)
                }}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M20 12a8 8 0 1 1-2.5-5.8L20 8.5" />
                  <path d="M20 3.5v5h-5" />
                </svg>
                Transcribe again
              </button>
            )}
            {long && (newest || !run) && toggleButton}
            {!done && opened.raw !== opened.text && (
              <div className="switch" role="group" aria-label="Show">
                <button aria-pressed={!said} onClick={() => setSaid(false)}>
                  Written
                </button>
                <button aria-pressed={said} onClick={() => setSaid(true)}>
                  Said
                </button>
              </div>
            )}
            {!run && deleteButton}
            {!newest && !long && !run && toggleButton}
          </div>
        </div>
      ) : (
        <button className="preview" aria-expanded={false} onClick={toggle}>
          <Preview take={opened} query={query} />
        </button>
      )}
    </article>
  )
}

/** The start of the take, or the part that was searched for in the voice it was found in. */
function Preview({ take, query }: { take: NonNullable<Take["opened"]>; query: string }) {
  const match = query && findInRecording(take, query)
  if (!match) return <span className="lines">{take.text.slice(0, PREVIEW_LENGTH)}</span>
  const part = excerpt(match, query, PREVIEW_LENGTH)
  return (
    <span className={`lines ${match.voice === "said" ? "said" : ""}`}>
      {part.before}
      <mark>{part.match}</mark>
      {part.after}
    </span>
  )
}
