import { excerpt, findInRecording } from "@sooth/client"
import type { Run } from "@sooth/client/runs"
import type { Take } from "@sooth/client/take-pages"
import { clock, day, duration, shortDuration } from "@sooth/client/time"
import type { OpenedRecording } from "@sooth/protocol"
import { useEffect, useId, useRef, useState, type MouseEvent } from "react"
import { RunView } from "./run-again"
import { SaidText } from "./said-text"
import { ConfirmButton, CopyIcon, explain, IconButton, useNotice } from "./ui"

/** Beyond this the newest take is set smaller, and folded until someone wants all of it. */
const LONG = 500
/** More than fits in the lines of a closed take. */
const PREVIEW_LENGTH = 500
const DOUBLE_CLICK_MS = 250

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
  const textId = useId()
  const article = useRef<HTMLElement>(null)
  const toggle = () => {
    setOpen(!open)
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
    const next = state ? ".run button" : "[aria-label='Transcribe again'], [aria-expanded]"
    article.current!.querySelector<HTMLElement>(next)?.focus({ preventScroll: true })
  }, [state])
  const deleteButton = (
    <ConfirmButton
      icon="trash"
      label="Delete"
      question="Delete for good"
      action={() => remove().catch((error: unknown) => say({ text: explain(error), failed: true }))}
    />
  )

  const long = (opened?.text.length ?? 0) > LONG
  const done = run?.state === "done" ? run : null
  const folded = newest && long && !open && !done
  const shown = done && version === "new" ? done.result : opened
  const label = !newest ? "Close" : open ? "Show less" : "Show all"
  const canToggle = !!opened && (newest ? long && !done : !run)
  /** Anywhere on it, except to select some of the text or to let go of what was selected. */
  const hadSelection = useRef(false)
  const closing = useRef<Timer>(undefined)
  useEffect(() => () => clearTimeout(closing.current), [])
  const press = (event: MouseEvent<HTMLElement>) => {
    const { target } = event.nativeEvent
    clearTimeout(closing.current)
    if (!canToggle || hadSelection.current || !getSelection()?.isCollapsed) return
    if (!(target instanceof Element) || target.closest("button, .run, .tools")) return
    // A second click selects a word.
    closing.current = setTimeout(toggle, DOUBLE_CLICK_MS)
  }
  return (
    <article
      ref={article}
      className={`${newest ? "latest" : "take"}${long ? " long" : ""}${open ? " open" : ""}`}
      onPointerDown={() => (hadSelection.current = !getSelection()?.isCollapsed)}
      onClick={press}
    >
      <p className="when">
        {newest && day(take.createdAt) !== "Today" && <span>{day(take.createdAt)} </span>}
        <time dateTime={new Date(take.createdAt).toISOString()}>{clock(take.createdAt)}</time>{" "}
        <span className="length" aria-label={duration(take.durationMs)} role="img">
          {shortDuration(take.durationMs)}
        </span>
      </p>
      {!opened || !shown ? (
        <div>
          <p>This one can’t be opened with your key. It may be damaged.</p>
          <div className="tools">{deleteButton}</div>
        </div>
      ) : open || newest ? (
        <div>
          <div id={textId} className={folded ? "folded" : undefined}>
            {!folded && shown.raw !== shown.text && <SaidText raw={shown.raw} text={shown.text} />}
            <p className="text written">{shown.text}</p>
          </div>
          {shown.cleanup === "failed" && (
            <p className="quiet">Tidying up didn’t work this time, so some of this is exactly as you said it.</p>
          )}
          {/* Holding the key down would start and cancel in turns, as each button takes the place of the other. */}
          <div
            className="controls"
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
            <div className="tools">
              <CopyIcon text={shown.text} />
              {!run && (
                <IconButton
                  icon="again"
                  label="Transcribe again"
                  onClick={() => {
                    setVersion("new")
                    start(opened)
                  }}
                />
              )}
              {!run && deleteButton}
              {canToggle && (
                <IconButton
                  icon={open ? "fold" : "unfold"}
                  label={label}
                  aria-expanded={open}
                  aria-controls={textId}
                  onClick={toggle}
                />
              )}
            </div>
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
