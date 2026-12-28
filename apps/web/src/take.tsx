import { fetchAudio, findInRecording } from "@sooth/client"
import { clock, day, duration } from "@sooth/client/time"
import { useEffect, useId, useRef, useState } from "react"
import { useAccount } from "./app"
import { SaidOrWritten } from "./said-or-written"
import type { Take } from "./takes"
import { ConfirmButton, CopyButton, explain, useNotice } from "./ui"

/** Beyond this the newest take is set smaller, and folded until someone wants all of it. */
const LONG = 500
const SEEKABLE_MS = 30_000
/** More than fits in the three lines of a closed take. */
const PREVIEW_LENGTH = 500

export function TakeView(props: {
  take: Take
  privateKey: CryptoKey
  query: string
  newest: boolean
  remove: () => Promise<void>
}) {
  const { take, privateKey, query, newest, remove } = props
  const { opened } = take
  const say = useNotice()
  const [isOpen, setOpen] = useState(false)
  const [started, setStarted] = useState(false)
  // Playing goes on when a newer take takes the place of this one.
  const open = isOpen || (started && !newest)
  const [said, setSaid] = useState(false)
  const textId = useId()
  const article = useRef<HTMLElement>(null)
  const toggle = () => {
    setOpen(!open)
    if (!newest) setStarted(false)
    const match = !open && opened && query && findInRecording(opened, query)
    if (match) setSaid(match.voice === "said")
    // The button that was pressed is replaced, so the focus moves to the one that undoes it.
    requestAnimationFrame(() => {
      article.current!.querySelector<HTMLElement>("[aria-expanded]")?.focus({ preventScroll: true })
      // Closing a long one from its end would leave the page far below it.
      if (open) article.current!.scrollIntoView({ block: "nearest" })
    })
  }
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
      ) : full ? (
        <div>
          <div id={textId} className={newest && long && !open ? "folded" : undefined}>
            <SaidOrWritten raw={opened.raw} text={opened.text} said={said} />
          </div>
          {opened.cleanup === "failed" && (
            <p className="quiet">Tidying up didn’t work this time, so some of this is exactly as you said it.</p>
          )}
          <div className="tools">
            <Player id={take.id} durationMs={take.durationMs} privateKey={privateKey} started={() => setStarted(true)} />
            {long && toggleButton}
            {opened.raw !== opened.text && (
              <div className="switch" role="group" aria-label="Show">
                <button aria-pressed={!said} onClick={() => setSaid(false)}>
                  Written
                </button>
                <button aria-pressed={said} onClick={() => setSaid(true)}>
                  Said
                </button>
              </div>
            )}
            <CopyButton text={said ? opened.raw : opened.text} />
            {deleteButton}
            {!newest && !long && toggleButton}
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
  const { voice, text, at } = match
  const start = at > 60 ? text.lastIndexOf(" ", at - 30) + 1 : 0
  const end = at + query.length
  return (
    <span className={`lines ${voice === "said" ? "said" : ""}`}>
      {start > 0 && "… "}
      {text.slice(start, at)}
      <mark>{text.slice(at, end)}</mark>
      {text.slice(end, end + PREVIEW_LENGTH)}
    </span>
  )
}

let playing: HTMLAudioElement | null = null

function Player(props: { id: string; durationMs: number; privateKey: CryptoKey; started(): void }) {
  const { id, durationMs, privateKey, started } = props
  const { api, me } = useAccount()
  const say = useNotice()
  const audio = useRef<HTMLAudioElement>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [state, setState] = useState<"paused" | "opening" | "playing">("paused")
  const [position, setPosition] = useState(0)
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url])

  const play = async () => {
    started()
    try {
      if (!url) {
        setState("opening")
        const opus = await fetchAudio(api, privateKey, me.id, id)
        // Rendering the source starts it, see autoPlay below.
        return setUrl(URL.createObjectURL(new Blob([opus], { type: "audio/ogg" })))
      }
      await audio.current!.play()
    } catch (error) {
      setState("paused")
      const damaged = error instanceof Error && error.name === "OpenError"
      say({ text: damaged ? "This recording can’t be opened. It may be damaged." : explain(error), failed: true })
    }
  }
  return (
    <>
      <button
        className="play"
        disabled={state === "opening"}
        onClick={() => (state === "playing" ? audio.current!.pause() : play())}
      >
        <svg width="14" height="16" viewBox="0 0 14 16" aria-hidden="true">
          {state === "playing" ? (
            <path d="M1 1h4v14H1zM9 1h4v14H9z" />
          ) : (
            <path d="M1 1.8v12.4c0 .8.9 1.3 1.6.8l10-6.2a1 1 0 0 0 0-1.6l-10-6.2C1.9.5 1 1 1 1.8Z" />
          )}
        </svg>
        {state === "playing" ? "Pause" : "Play"}
      </button>
      {durationMs >= SEEKABLE_MS && (
        <input
          className="position"
          type="range"
          aria-label="Position in the recording"
          aria-valuetext={`${duration(position * 1000)} of ${duration(durationMs)}`}
          max={durationMs / 1000}
          step="any"
          value={position}
          disabled={!url}
          onChange={(event) => (audio.current!.currentTime = event.target.valueAsNumber)}
        />
      )}
      {url && (
        <audio
          ref={audio}
          src={url}
          autoPlay
          onPlay={(event) => {
            if (playing !== event.currentTarget) playing?.pause()
            playing = event.currentTarget
            setState("playing")
          }}
          onPause={() => setState("paused")}
          onCanPlay={(event) => event.currentTarget.paused && setState("paused")}
          onTimeUpdate={(event) => setPosition(event.currentTarget.currentTime)}
          onError={() => {
            setState("paused")
            say({ text: "This browser can’t play the recording. Try a newer one.", failed: true })
          }}
        />
      )}
    </>
  )
}
