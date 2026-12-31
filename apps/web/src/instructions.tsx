import type { LiveAccount } from "@sooth/client/live-account"
import { INSTRUCTIONS_MAX_LENGTH, type SettingsPatch } from "@sooth/protocol"
import { useState } from "react"
import { OpenableRow } from "./row"
import { useTries } from "./tries"
import { Field, useBusy } from "./ui"

/** What someone wants from the tidy-up. They can see what it does to their own recordings before they save it. */
export function Instructions(props: {
  live: LiveAccount
  saved: string
  change: (patch: SettingsPatch) => Promise<void>
}) {
  const { live, saved, change } = props
  const [typed, setTyped] = useState(saved)
  const [saving, save] = useBusy()
  const cleanupInstructions = typed.trim()
  const tries = useTries(live, { cleanupInstructions })
  return (
    <OpenableRow
      icon="note"
      name="Your instructions"
      value={cleanupInstructions === saved ? saved || "None" : "Not saved yet"}
      onClose={() => live.tries.clear()}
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
          {tries.button}
        </div>
      </form>
      {tries.list}
    </OpenableRow>
  )
}
