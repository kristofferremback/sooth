import type { LiveSettings } from "@sooth/client/live-settings"
import { readWords } from "@sooth/client/words"
import { WORDS_MAX, type WordsChange } from "@sooth/protocol"
import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent, type SubmitEvent } from "react"
import { Icon } from "./icon"
import { explain, focusHeading, IconButton, Screen, useConfirm, useNotice } from "./ui"

const NEAR_LIMIT = WORDS_MAX - 10
const HOLD_MS = 450
/** A finger is never quite still. */
const HOLD_PX = 10

export function Words({ settings }: { settings: LiveSettings }) {
  const { words } = useSyncExternalStore(settings.subscribe, settings.get)
  const say = useNotice()
  const list = useRef<HTMLUListElement>(null)
  /** Null when someone isn't choosing several. */
  const [chosen, setChosen] = useState<string[] | null>(null)
  const [typed, setTyped] = useState("")
  const change = (words: WordsChange) =>
    settings.changeWords(words).catch((error: unknown) => {
      say({ text: `Your words weren’t saved. ${explain(error)}`, failed: true })
      throw error
    })
  const stop = () => {
    setChosen(null)
    focusHeading()
  }
  useEffect(() => {
    if (!chosen) return
    const escape = (event: KeyboardEvent) => event.key === "Escape" && stop()
    document.addEventListener("keydown", escape)
    return () => document.removeEventListener("keydown", escape)
  }, [chosen])

  const remove = async (word: string) => {
    // The pressed button goes away, so its neighbour takes the focus.
    const at = words.indexOf(word)
    const buttons = list.current!.querySelectorAll("button")
    const neighbour = buttons[at + 1] ?? buttons[at - 1]
    if (neighbour) neighbour.focus({ preventScroll: true })
    else focusHeading()
    await change({ remove: [word] }).catch(() => {})
  }

  // Some may be gone: removed here just now, or by another device.
  const left = chosen && words.filter((word) => chosen.includes(word))
  const picked = left?.length || !chosen?.length ? left : null
  return (
    <Screen
      title="Words"
      hideTitle
      stone={
        picked ? (
          <Picked
            key={picked.join()}
            count={picked.length}
            stop={stop}
            remove={() => change({ remove: picked }).then(stop, () => {})}
          />
        ) : (
          <AddWord words={words} change={change} typed={typed} type={setTyped} />
        )
      }
    >
      <ul ref={list} className="words">
        {words.map((word) => {
          const key = word.toLowerCase()
          if (!picked)
            return <Word key={key} word={word} remove={() => remove(word)} choose={() => setChosen([word])} />
          const checked = picked.includes(word)
          return (
            <Choosable
              key={key}
              word={word}
              checked={checked}
              isFirst={checked && picked.length === 1}
              toggle={() => setChosen(checked ? picked.filter((other) => other !== word) : [...picked, word])}
            />
          )
        })}
      </ul>
      {words.length >= NEAR_LIMIT && (
        <p className="inset small">
          {words.length} of {WORDS_MAX} words used
        </p>
      )}
      {!words.length && <p className="inset quiet">Sooth spells what you add here your way.</p>}
    </Screen>
  )
}

/** Holding it starts choosing several. So does a press with Shift, Ctrl or Command, as elsewhere on a computer. */
function useHold(held: () => void) {
  const from = useRef<{ x: number; y: number; timer: Timer }>(undefined)
  const letGo = () => clearTimeout(from.current?.timer)
  useEffect(() => letGo, [])
  return {
    onPointerDown({ button, clientX: x, clientY: y }: PointerEvent) {
      letGo()
      if (button === 0) from.current = { x, y, timer: setTimeout(held, HOLD_MS) }
    },
    onPointerMove({ clientX, clientY }: PointerEvent) {
      if (from.current && Math.hypot(clientX - from.current.x, clientY - from.current.y) > HOLD_PX) letGo()
    },
    onPointerUp: letGo,
    onPointerCancel: letGo,
    // What a phone's browser does with a long press.
    onContextMenu: (event: { preventDefault(): void }) => event.preventDefault(),
    onClickCapture(event: React.MouseEvent) {
      if (!event.shiftKey && !event.ctrlKey && !event.metaKey) return
      event.stopPropagation()
      held()
    },
  }
}

function Word({ word, remove, choose }: { word: string; remove: () => Promise<void>; choose: () => void }) {
  const { asks, button } = useConfirm(remove)
  const label = asks ? `Remove ${word} for good` : `Remove ${word}`
  return (
    <li className={asks ? "word asks" : "word"} title="Hold to choose several" {...useHold(choose)}>
      <span>{word}</span>
      <button aria-label={label} title={label} aria-description="Press with Shift to choose several" {...button}>
        <Icon name={asks ? "trash" : "close"} size={asks ? 20 : 16} />
      </button>
      <span className="unseen" aria-live="polite">
        {asks && label}
      </span>
    </li>
  )
}

function Choosable(props: { word: string; checked: boolean; isFirst: boolean; toggle: () => void }) {
  const { word, checked, isFirst, toggle } = props
  return (
    <li>
      <button className="word" role="checkbox" aria-checked={checked} autoFocus={isFirst} onClick={toggle}>
        <span>{word}</span>
        <span className="end">{checked ? <Icon name="tick" size={18} /> : <span className="circle" />}</span>
      </button>
    </li>
  )
}

function Picked({ count, stop, remove }: { count: number; stop: () => void; remove: () => Promise<void> }) {
  const { asks, button } = useConfirm(remove)
  const what = `${count} ${count === 1 ? "word" : "words"}`
  const label = asks ? `Remove ${what} for good` : `Remove ${what}`
  return (
    <div className="bar">
      <IconButton icon="close" label="Stop choosing" onClick={stop} />
      <p role="status">{asks ? `Remove ${what}?` : `${count} selected`}</p>
      <button
        className={asks ? "tool only-icon asks" : "tool only-icon"}
        aria-label={label}
        title={label}
        {...button}
        disabled={button.disabled || !count}
      >
        <Icon name="trash" />
      </button>
    </div>
  )
}

function AddWord(props: {
  words: string[]
  change: (words: WordsChange) => Promise<unknown>
  typed: string
  type: (text: string) => void
}) {
  const { words, change, typed, type } = props
  const [problem, setProblem] = useState<string | null>(null)
  const add = (event: SubmitEvent) => {
    event.preventDefault()
    const read = readWords(typed, words)
    if ("problem" in read) return setProblem(read.problem)
    if (!read.add.length) return
    setProblem(null)
    type("")
    change(read).catch(() => type(typed))
  }
  return (
    <>
      <p id="word-problem" className="problem" role="alert">
        {problem}
      </p>
      <form className="bar" onSubmit={add}>
        <textarea
          rows={1}
          aria-label="Add a name or term"
          aria-invalid={problem !== null}
          aria-describedby="word-problem"
          placeholder="Add a name or term"
          value={typed}
          onChange={(event) => type(event.target.value)}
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
    </>
  )
}
