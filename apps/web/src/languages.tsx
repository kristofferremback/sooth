import type { LiveSettings } from "@sooth/client/live-settings"
import { aboutSpokenLanguages, describeSpokenLanguages, readLanguage, spokenLanguages } from "@sooth/client/listens"
import type { Settings } from "@sooth/protocol"
import { useState, type SubmitEvent } from "react"
import { OpenableRow } from "./row"
import { explain, Field, focusHeld, IconButton, useNotice } from "./ui"

/** What someone speaks. Sooth learns it from them, or they say it. */
export function Languages({ live, settings }: { live: LiveSettings; settings: Settings }) {
  const [typed, setTyped] = useState("")
  const say = useNotice()
  const save = (saving: Promise<void>) =>
    saving.catch((error: unknown) => say({ text: `That wasn’t saved. ${explain(error)}`, failed: true }))
  const { language, problem } = readLanguage(typed, settings)
  const add = (event: SubmitEvent) => {
    event.preventDefault()
    if (!language) return
    setTyped("")
    void save(live.addLanguage(language.code))
  }
  return (
    <OpenableRow icon="languages" name="Languages" value={describeSpokenLanguages(settings)}>
      <p className="quiet">{aboutSpokenLanguages(settings)}</p>
      <ul className="rows spoken">
        {spokenLanguages(settings).map(({ code, name, understood }) => (
          <li key={code}>
            <p>
              {name}
              {!understood && <span className="about">The model that listens now doesn’t understand it.</span>}
            </p>
            <IconButton
              icon="close"
              label={`Remove ${name}`}
              onClick={() => {
                focusHeld()
                void save(live.removeLanguage(code))
              }}
            />
          </li>
        ))}
      </ul>
      <form className="language" onSubmit={add} noValidate>
        <Field label="Add a language" problem={problem}>
          {(field) => (
            <input {...field} value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" />
          )}
        </Field>
        <button className="primary" disabled={!language}>
          Add {language?.name}
        </button>
      </form>
    </OpenableRow>
  )
}
