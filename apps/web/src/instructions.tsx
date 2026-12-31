import type { LiveAccount } from "@sooth/client/live-account"
import type { LiveSettings } from "@sooth/client/live-settings"
import { clock, day } from "@sooth/client/time"
import { ABOUT_LATEST, NOTHING_TO_TRY, PIN_LABEL, type Try } from "@sooth/client/tries"
import { INSTRUCTIONS_MAX_LENGTH, type SettingsPatch } from "@sooth/protocol"
import { useState, useSyncExternalStore } from "react"
import { useChewing } from "./one-stone"
import { OpenableRow } from "./row"
import { BeforeText } from "./said-text"
import { explain, Field, IconButton, useBusy, useNotice } from "./ui"

/** What someone wants from the tidy-up. They can see what it does to their own recordings before they save it. */
export function Instructions(props: {
  live: LiveAccount
  saved: string
  change: (patch: SettingsPatch) => Promise<void>
}) {
  const { live, saved, change } = props
  const { settings, tries } = live
  const [typed, setTyped] = useState(saved)
  const [saving, save] = useBusy()
  const say = useNotice()
  const tried = useSyncExternalStore(tries.subscribe, tries.getState)
  const examples = useSyncExternalStore(settings.subscribe, settings.getExamples)
  useChewing(tried.busy)
  const cleanupInstructions = typed.trim()
  const start = async () => {
    try {
      if ((await tries.start(cleanupInstructions)) === "none") say({ text: NOTHING_TO_TRY })
    } catch (error) {
      say({ text: explain(error), failed: true })
    }
  }
  return (
    <OpenableRow
      icon="note"
      name="Your instructions"
      value={cleanupInstructions === saved ? saved || "None" : "Not saved yet"}
      onClose={() => tries.clear()}
    >
      <form
        className="instructions"
        onSubmit={(event) => {
          event.preventDefault()
          void save(() => change({ cleanupInstructions }))
        }}
      >
        <Field label="How should your text turn out?" problem={null}>
          {(field) => (
            <textarea
              {...field}
              rows={3}
              maxLength={INSTRUCTIONS_MAX_LENGTH}
              placeholder="In WhatsApp, write in lowercase."
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          )}
        </Field>
        <div className="tools">
          <button className="primary" disabled={saving || cleanupInstructions === saved}>
            Save instructions
          </button>
          <button type="button" className="tool" disabled={tried.busy} onClick={start}>
            {tried.busy ? "Trying" : "Try"}
          </button>
        </div>
      </form>
      {tried.tries.length > 0 && (
        <div className={tried.instructions === cleanupInstructions ? "tries" : "tries stale"} aria-live="polite">
          {!examples.length && <p className="small">{ABOUT_LATEST}</p>}
          {tried.tries.map((one) => (
            <Tried key={one.id} one={one} settings={settings} />
          ))}
        </div>
      )}
    </OpenableRow>
  )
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
