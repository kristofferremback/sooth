import type { LiveSettings } from "@sooth/client/live-settings"
import { readWords } from "@sooth/client/words"
import { WORDS_MAX, type WordsChange } from "@sooth/protocol"
import { useRef, useState, useSyncExternalStore, type SubmitEvent } from "react"
import { explain, Field, Screen, useNotice } from "./ui"

const NEAR_LIMIT = WORDS_MAX - 10

export function Words({ settings }: { settings: LiveSettings }) {
  const { words } = useSyncExternalStore(settings.subscribe, settings.get)
  const say = useNotice()
  const list = useRef<HTMLUListElement>(null)
  const [typed, setTyped] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const change = (words: WordsChange) =>
    settings.changeWords(words).catch((error: unknown) => {
      say({ text: `Your words weren’t saved. ${explain(error)}`, failed: true })
      throw error
    })

  const add = (event: SubmitEvent) => {
    event.preventDefault()
    const read = readWords(typed, words)
    if ("problem" in read) return setProblem(read.problem)
    if (!read.add.length) return
    setProblem(null)
    setTyped("")
    change(read).catch(() => setTyped(typed))
  }

  const remove = (word: string) => {
    const at = words.indexOf(word)
    say({
      text: `Removed ${word}`,
      undo: () => void change({ add: [word] }).catch(() => {}),
    })
    // The pressed button goes away, so its neighbour takes the focus.
    const buttons = list.current!.querySelectorAll("button")
    const neighbour = buttons[at + 1] ?? buttons[at - 1]
    neighbour?.focus({ preventScroll: true })
    change({ remove: [word] }).catch(() => {})
  }

  return (
    <Screen title="Words">
      <p className="inset">Names and terms to spell your way. {words.length > 0 && "Press one to remove it."}</p>
      <form className="inset add" onSubmit={add}>
        <Field label="Add words, separated by commas" problem={problem}>
          {(field) => (
            <textarea
              {...field}
              rows={1}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return
                event.preventDefault()
                event.currentTarget.form!.requestSubmit()
              }}
              autoCapitalize="none"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="done"
            />
          )}
        </Field>
        <button className="primary">Add</button>
      </form>
      {words.length >= NEAR_LIMIT && (
        <p className="inset quiet">
          {words.length} of {WORDS_MAX} words used
        </p>
      )}
      <ul ref={list} className="inset words written">
        {words.map((word) => (
          <li key={word.toLowerCase()}>
            <button aria-label={`Remove ${word}`} onClick={() => remove(word)}>
              <span>{word}</span>
            </button>{" "}
          </li>
        ))}
      </ul>
    </Screen>
  )
}
