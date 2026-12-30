import type { LiveSettings } from "@sooth/client/live-settings"
import { readWords } from "@sooth/client/words"
import { WORDS_MAX, type WordsChange } from "@sooth/protocol"
import { useRef, useState, useSyncExternalStore, type SubmitEvent } from "react"
import { explain, IconButton, Screen, useNotice } from "./ui"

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
    <Screen title="Words" hideTitle>
      <form className="inset add-word" onSubmit={add}>
        <textarea
          rows={1}
          aria-label="Add a name or term"
          aria-invalid={problem !== null}
          aria-describedby="word-problem"
          placeholder="Add a name or term"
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
        <IconButton icon="add" label="Add" />
      </form>
      <p id="word-problem" className="inset problem" role="alert">
        {problem}
      </p>
      {!words.length && <p className="inset quiet">Sooth spells what you add here your way.</p>}
      {words.length >= NEAR_LIMIT && (
        <p className="inset quiet">
          {words.length} of {WORDS_MAX} words used
        </p>
      )}
      <ul ref={list} className="inset words">
        {words.map((word) => (
          <li key={word.toLowerCase()}>
            <span className="written">{word}</span>
            <IconButton icon="close" label={`Remove ${word}`} onClick={() => remove(word)} />
          </li>
        ))}
      </ul>
    </Screen>
  )
}
