import { WORD_MAX_LENGTH, WORDS_MAX } from "@sooth/protocol"
import { useRef, useState, type SubmitEvent } from "react"
import { useAccount } from "./app"
import { explain, Field, Screen, useNotice } from "./ui"

const NEAR_LIMIT = WORDS_MAX - 10

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const without = (words: string[], gone: string) => words.filter((word) => !same(word, gone))

export function Words() {
  const { settings, changeSettings } = useAccount()
  const { words } = settings
  const say = useNotice()
  const list = useRef<HTMLUListElement>(null)
  const [typed, setTyped] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const change = (edit: (words: string[]) => string[]) =>
    changeSettings(({ words }) => ({ words: edit(words) })).catch((error: unknown) => {
      say({ text: `Your words weren’t saved. ${explain(error)}`, failed: true })
      throw error
    })

  const add = (event: SubmitEvent) => {
    event.preventDefault()
    const added = typed
      .split(/[\n,]/)
      .map((word) => word.trim())
      .filter(Boolean)
    if (!added.length) return
    const tooLong = added.find((word) => word.length > WORD_MAX_LENGTH)
    if (tooLong) {
      return setProblem(`“${tooLong.slice(0, 20)}…” is longer than ${WORD_MAX_LENGTH} characters. Shorten it.`)
    }
    const isNew = added.filter(
      (word, i) => !words.some((other) => same(word, other)) && added.findIndex((other) => same(word, other)) === i,
    )
    const excess = words.length + isNew.length - WORDS_MAX
    if (excess > 0) return setProblem(`There’s room for ${WORDS_MAX} words, and this is ${excess} too many.`)
    setProblem(null)
    setTyped("")
    change((words) => [...words, ...added]).catch(() => setTyped(typed))
  }

  const remove = (word: string) => {
    const at = words.indexOf(word)
    say({
      text: `Removed ${word}`,
      undo: () => void change((words) => without(words, word).toSpliced(at, 0, word)).catch(() => {}),
    })
    // The pressed button goes away, so its neighbour takes the focus.
    const buttons = list.current!.querySelectorAll("button")
    const neighbour = buttons[at + 1] ?? buttons[at - 1]
    neighbour?.focus({ preventScroll: true })
    change((words) => without(words, word)).catch(() => {})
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
