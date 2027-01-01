import { excerpt, findInRecording } from "@sooth/client"
import { describeNew, SHORT_STATE, type Run } from "@sooth/client/runs"
import type { Take } from "@sooth/client/take-pages"
import { clock, day, duration, shortDuration } from "@sooth/client/time"
import type { OpenedRecording } from "@sooth/protocol"
import { useEffect, useRef, useState, type MouseEvent, type ReactNode, type Ref } from "react"
import { SaidText } from "./said-text"
import { useChewing } from "./one-stone"
import { CloseUnseen } from "./row"
import { ConfirmButton, CopyIcon, explain, IconButton, StoneFoot, Switch, useBusy, useNotice } from "./ui"

/** Beyond this the stone sets a text smaller. */
const LONG = 280
/** More than fits in the lines of a row. */
const PREVIEW_LENGTH = 500

const Length = ({ ms }: { ms: number }) => (
  <span className="length" aria-label={duration(ms)} role="img">
    {shortDuration(ms)}
  </span>
)

const Clock = ({ at }: { at: number }) => <time dateTime={new Date(at).toISOString()}>{clock(at)}</time>

/** Puts the snippets in a text. */
export type Fill = (text: string) => string

export interface TakeRowProps {
  take: Take
  query: string
  /** The stone opens it in the list. Otherwise it is beside that, where it always holds one. */
  opens: boolean
  held: boolean
  run: Run | undefined
  fill: Fill
  press: (event: MouseEvent<HTMLElement>) => void
}

/** A text in the list. */
export function TakeRow(props: TakeRowProps & { row: Ref<HTMLButtonElement> }) {
  const { take, query, opens, held, run, fill, press, row } = props
  return (
    <button
      ref={row}
      className={held ? "row take on" : "row take"}
      {...(opens ? { "aria-expanded": held } : { "aria-pressed": held })}
      onClick={press}
    >
      <Clock at={take.createdAt} />
      {take.opened ? (
        <Preview raw={take.opened.raw} text={fill(take.opened.text)} query={query} />
      ) : (
        <span className="lines quiet">Can’t be opened</span>
      )}
      {run ? <span className="length run">{SHORT_STATE[run.state]}</span> : <Length ms={take.durationMs} />}
    </button>
  )
}

/** The start of the take, or the part that was searched for in the voice it was found in. */
function Preview({ raw, text, query }: { raw: string; text: string; query: string }) {
  const match = query && findInRecording({ raw, text }, query)
  if (!match)
    return (
      <span className="lines" dir="auto">
        {text.slice(0, PREVIEW_LENGTH)}
      </span>
    )
  const part = excerpt(match, query, PREVIEW_LENGTH)
  return (
    <span className={match.voice === "said" ? "lines said" : "lines"} dir="auto">
      {part.before}
      <mark>{part.match}</mark>
      {part.after}
    </span>
  )
}

const VERSIONS = [
  { id: "old", name: "Old" },
  { id: "new", name: "New" },
] as const
type Version = (typeof VERSIONS)[number]["id"]

/** What the stone holds: how it was said, how it was written, and what can be done with it. */
export function HeldTake(props: {
  take: Take
  /** Beside the list there is always one, so there it can't be closed. */
  close: (() => void) | undefined
  run: Run | undefined
  fill: Fill
  pin: ReactNode
  start: (take: OpenedRecording) => void
  stop: () => void
  keep: (take: OpenedRecording, run: Run & { state: "done" }) => Promise<void>
  drop: () => void
  remove: () => Promise<void>
}) {
  const { take, close, run, fill, pin, start, stop, keep, drop, remove } = props
  const { opened, createdAt } = take
  const say = useNotice()
  const [version, setVersion] = useState<Version>("new")
  const [busy, finish] = useBusy()
  const end = useRef<HTMLDivElement>(null)
  const state = run?.state
  const before = useRef(state)
  useEffect(() => {
    if (before.current === state) return
    before.current = state
    // The button that had the focus is gone.
    if (document.activeElement !== document.body) return
    end.current!.querySelector<HTMLElement>("[aria-label='Transcribe again'], input:checked, .tools button")?.focus()
  }, [state])
  useChewing(state !== undefined && state !== "done")

  const when = (
    <>
      {day(createdAt) !== "Today" && `${day(createdAt)} `}
      <Clock at={createdAt} /> <Length ms={take.durationMs} />
    </>
  )
  const deleteButton = (
    <ConfirmButton
      icon="trash"
      label="Delete"
      question="Delete for good"
      action={() => remove().catch((error: unknown) => say({ text: explain(error), failed: true }))}
    />
  )
  if (!opened) {
    return (
      <>
        <p className="texts">This one can’t be opened with your key. It may be damaged.</p>
        <StoneFoot close={close} tools={deleteButton}>
          {when}
        </StoneFoot>
      </>
    )
  }
  const done = run?.state === "done" ? run : null
  const shown = done && version === "new" ? done.result : opened
  const text = fill(shown.text)
  return (
    <>
      <div className={text.length > LONG ? "texts long" : "texts"}>
        {shown.raw !== shown.text && <SaidText raw={shown.raw} text={shown.text} />}
        <p className="text written">{text}</p>
        {shown.cleanup === "failed" && (
          <p className="small">Tidying up didn’t work this time, so some of this is exactly as you said it.</p>
        )}
      </div>
      {/* Holding the key down would start and cancel in turns, as each button takes the place of the other. */}
      <div
        ref={end}
        className="end"
        onKeyDown={(event) => event.repeat && event.key === "Enter" && event.preventDefault()}
      >
        {done ? (
          <div className="choice">
            <p className="small" role="status">
              {describeNew(done)}
            </p>
            <Switch label="Which text" options={VERSIONS} value={version} onChange={setVersion} />
            <div className="tools">
              <button className="tool" disabled={busy} onClick={drop}>
                Keep the old one
              </button>
              <button className="primary" disabled={busy} onClick={() => void finish(() => keep(opened, done))}>
                Use the new text
              </button>
            </div>
            {close && <CloseUnseen close={close} />}
          </div>
        ) : run ? (
          <StoneFoot
            close={close}
            tools={
              <button className="tool" onClick={stop}>
                Cancel
              </button>
            }
          >
            <span role="status">Transcribing again</span>
          </StoneFoot>
        ) : (
          <StoneFoot
            close={close}
            tools={
              <>
                <IconButton
                  icon="again"
                  label="Transcribe again"
                  onClick={() => {
                    setVersion("new")
                    start(opened)
                  }}
                />
                {deleteButton}
                <CopyIcon text={text} />
              </>
            }
          >
            <div className="pinned">
              {pin}
              <span>{when}</span>
            </div>
          </StoneFoot>
        )}
      </div>
    </>
  )
}
