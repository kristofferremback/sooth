import type { LiveAccount } from "@sooth/client/live-account"
import type { LiveSettings } from "@sooth/client/live-settings"
import { clock, day } from "@sooth/client/time"
import { ABOUT_LATEST, NOTHING_TO_TRY, PIN_LABEL, type Try, type TriedChange } from "@sooth/client/tries"
import { useSyncExternalStore } from "react"
import { useChewing } from "./one-stone"
import { BeforeText } from "./said-text"
import { explain, IconButton, useNotice } from "./ui"

/** What a change to the tidy-up does to someone's own recordings, before they save it. */
export function useTries({ settings, tries }: LiveAccount, change: TriedChange) {
  const say = useNotice()
  const tried = useSyncExternalStore(tries.subscribe, tries.getState)
  const examples = useSyncExternalStore(settings.subscribe, settings.getExamples)
  useChewing(tried.busy)
  const start = async () => {
    try {
      if ((await tries.start(change)) === "none") say({ text: NOTHING_TO_TRY })
    } catch (error) {
      say({ text: explain(error), failed: true })
    }
  }
  const isStale = JSON.stringify(tried.change) !== JSON.stringify(change)
  return {
    button: (
      <button type="button" className="tool" disabled={tried.busy} onClick={start}>
        {tried.busy ? "Trying" : "Try"}
      </button>
    ),
    list: tried.tries.length > 0 && (
      <div className={isStale ? "tries stale" : "tries"} aria-live="polite">
        {!examples.length && <p className="small">{ABOUT_LATEST}</p>}
        {tried.tries.map((one) => (
          <Tried key={one.id} one={one} settings={settings} />
        ))}
      </div>
    ),
  }
}

function Tried({ one: { id, createdAt, before, after, failed }, settings }: { one: Try; settings: LiveSettings }) {
  const when = `${day(createdAt)} ${clock(createdAt)}`
  return (
    <figure className="try">
      <figcaption className="about">
        {when}
        {after === before && ", stays the same"}
        <Pin id={id} settings={settings} when={when} />
      </figcaption>
      {after !== before && <BeforeText before={before} after={after} />}
      {after !== null && <p className="text written">{after}</p>}
      {failed && <p className="small">Tidying up didn’t work this time. Try again.</p>}
    </figure>
  )
}

/** Keeps a recording for trying instructions on. `when` tells it from the others on the page. */
export function Pin({ id, settings, when }: { id: string; settings: LiveSettings; when?: string }) {
  const isPinned = useSyncExternalStore(settings.subscribe, settings.getExamples).includes(id)
  const say = useNotice()
  return (
    <IconButton
      icon="pin"
      label={PIN_LABEL + (when ? `, ${when}` : "")}
      aria-pressed={isPinned}
      onClick={async () => {
        try {
          await (isPinned ? settings.removeExample(id) : settings.addExample(id))
          if (!isPinned) say({ text: "Your instructions will be tried on this one." })
        } catch (error) {
          say({ text: explain(error), failed: true })
        }
      }}
    />
  )
}
