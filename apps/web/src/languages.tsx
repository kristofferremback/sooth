import type { LiveSettings } from "@sooth/client/live-settings"
import { aboutSpokenLanguages, describeSpokenLanguages, spokenLanguages, suggestLanguages } from "@sooth/client/listens"
import type { Settings } from "@sooth/protocol"
import { useState, type KeyboardEvent, type SubmitEvent } from "react"
import { Icon } from "./icon"
import { OpenableRow } from "./row"
import { explain, Field, focusHeld, IconButton, useNotice } from "./ui"

/** What someone speaks. Sooth learns it from them, or they say it. */
export function Languages({ live, settings }: { live: LiveSettings; settings: Settings }) {
  const [typed, setTyped] = useState("")
  /** The suggestion that Enter adds. */
  const [active, setActive] = useState(0)
  const say = useNotice()
  const save = (saving: Promise<void>) =>
    saving.catch((error: unknown) => say({ text: `That wasn’t saved. ${explain(error)}`, failed: true }))
  const { suggestions, problem } = suggestLanguages(typed, settings)
  // Sooth may learn one while they type, which leaves fewer to suggest.
  const chosen = suggestions[active] ?? suggestions[0]
  const type = (text: string) => {
    setTyped(text)
    setActive(0)
  }
  const add = (code: string) => {
    type("")
    void save(live.addLanguage(code))
  }
  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    if (chosen) add(chosen.code)
  }
  const move = (event: KeyboardEvent) => {
    if (event.key === "Escape" && typed) {
      // Or it would close the row too.
      event.stopPropagation()
      return type("")
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
    if (!step || !suggestions.length) return
    event.preventDefault()
    setActive((active + step + suggestions.length) % suggestions.length)
  }
  return (
    <OpenableRow icon="languages" name="Languages" value={describeSpokenLanguages(settings)}>
      <form onSubmit={submit} noValidate>
        <Field label="Add a language" problem={problem}>
          {(field) => (
            <input
              {...field}
              value={typed}
              onChange={(event) => type(event.target.value)}
              onKeyDown={move}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={chosen !== undefined}
              aria-controls="suggested-languages"
              aria-activedescendant={chosen && `language-${chosen.code}`}
              autoComplete="off"
            />
          )}
        </Field>
      </form>
      <ul id="suggested-languages" className="suggestions" role="listbox" aria-label="Languages to add">
        {suggestions.map(({ code, name }, index) => (
          <li
            key={code}
            id={`language-${code}`}
            role="option"
            aria-selected={code === chosen?.code}
            // The field keeps the focus, for the next one.
            onMouseDown={(event) => event.preventDefault()}
            onPointerMove={() => setActive(index)}
            onClick={() => add(code)}
          >
            {name}
            <Icon name="add" />
          </li>
        ))}
      </ul>
      {!typed.trim() && (
        <>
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
        </>
      )}
    </OpenableRow>
  )
}
