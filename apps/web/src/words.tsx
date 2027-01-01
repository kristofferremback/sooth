import type { LiveSettings } from "@sooth/client/live-settings"
import { readSnippet } from "@sooth/client/snippets"
import { readWords } from "@sooth/client/words"
import { WORDS_MAX, type Snippet, type WordsChange } from "@sooth/protocol"
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type PointerEvent,
  type RefObject,
  type SetStateAction,
  type SubmitEvent,
} from "react"
import { Icon } from "./icon"
import { BesideList, Held, HeldRow, MouthPlace, useWide } from "./one-stone"
import { OpenableRows, useCloseAll, useOpenable } from "./row"
import { explain, Field, focusHeading, IconButton, useBusy, useConfirm, useNotice, wear } from "./ui"

const NEAR_LIMIT = WORDS_MAX - 10
const HOLD_MS = 450
/** A finger is never quite still. */
const HOLD_PX = 10

export function Words({ settings }: { settings: LiveSettings }) {
  const { words } = useSyncExternalStore(settings.subscribe, settings.get)
  const now = useSyncExternalStore(settings.subscribe, settings.getSnippets)
  /** Those from when the open form was opened. Without its row, what was typed in it would be gone. */
  const [before, setBefore] = useState<Snippet[] | null>(null)
  const snippets = before ?? now
  const keep = (keeps: boolean) => setBefore(keeps ? settings.getSnippets() : null)
  const say = useNotice()
  const list = useRef<HTMLUListElement>(null)
  /** Null when someone isn't choosing several. */
  const [chosen, setChosen] = useState<string[] | null>(null)
  const [typed, setTyped] = useState("")
  const writing = useRef(false)
  const wide = useWide()
  // In a narrow window the page ends near the thumb, and is scrolled up from there.
  useLayoutEffect(() => {
    if (!wide) document.querySelector(".list")!.scrollTop = 1e6
  }, [wide])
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
    const buttons = list.current!.querySelectorAll<HTMLElement>(".word > button")
    const neighbour = buttons[at + 1] ?? buttons[at - 1]
    if (neighbour) neighbour.focus({ preventScroll: true })
    else focusHeading()
    await change({ remove: [word] }).catch(() => {})
  }

  // Some may be gone: removed here just now, or by another device.
  const left = chosen && words.filter((word) => chosen.includes(word))
  const picked = left?.length || !chosen?.length ? left : null
  const addWord = <AddWord {...{ words, change, typed, writing }} type={setTyped} />
  return (
    <OpenableRows title="Words" className={picked ? "from-end choosing" : "from-end"} top={wide && addWord}>
      <section aria-label="Snippets">
        {snippets.map((snippet) => (
          <SnippetRow key={snippet.phrase.toLowerCase()} snippet={snippet} settings={settings} keep={keep} />
        ))}
        <SnippetRow settings={settings} keep={keep} />
      </section>
      {!words.length && !snippets.length && (
        <p className="hint quiet">
          Sooth spells what you add here your way. A snippet writes a longer text when you say a phrase.
        </p>
      )}
      <ul ref={list} className="words" aria-label="Words">
        {words.map((word) => {
          const key = word.toLowerCase()
          if (!picked) {
            return <Word key={key} word={word} remove={() => remove(word)} choose={() => setChosen([word])} />
          }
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
        {!wide && !picked && <li className="last">{addWord}</li>}
      </ul>
      {words.length >= NEAR_LIMIT && (
        <p className="hint small">
          {words.length} of {WORDS_MAX} words used
        </p>
      )}
      {picked && (
        <Picked
          count={picked.length}
          stop={stop}
          remove={() =>
            change({ remove: picked }).then(
              // By now someone may be doing something else.
              () => setChosen((now) => (now === chosen ? null : now)),
              () => {},
            )
          }
        />
      )}
    </OpenableRows>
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
    <li
      className={asks ? "word asks" : "word"}
      style={{ borderRadius: wear(word, 20) }}
      title="Hold to choose several"
      {...useHold(choose)}
    >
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
      <button
        className="word"
        style={{ borderRadius: wear(word, 20) }}
        role="checkbox"
        aria-checked={checked}
        autoFocus={isFirst}
        onClick={toggle}
      >
        <span>{word}</span>
        <span className="end">{checked ? <Icon name="tick" size={18} /> : <span className="circle" />}</span>
      </button>
    </li>
  )
}

function Picked({ count, stop, remove }: { count: number; stop: () => void; remove: () => Promise<void> }) {
  const { asks, button } = useConfirm(remove)
  const closeAll = useCloseAll()
  useEffect(closeAll, [])
  const what = `${count} ${count === 1 ? "word" : "words"}`
  const label = asks ? `Remove ${what} for good` : `Remove ${what}`
  return (
    <BesideList>
      <Held className="picked">
        <p role="status">{asks ? `Remove ${what}?` : `${count} selected`}</p>
        <div className="foot">
          <IconButton icon="close" label="Stop choosing" onClick={stop} />
          <MouthPlace />
          <IconButton
            icon="trash"
            label={label}
            className={asks ? "tool only-icon asks" : "tool only-icon"}
            {...button}
            disabled={button.disabled || !count}
          />
        </div>
      </Held>
    </BesideList>
  )
}

/** Without a snippet it adds one. */
function SnippetRow(props: { snippet?: Snippet; settings: LiveSettings; keep: (keeps: boolean) => void }) {
  const { snippet, settings, keep } = props
  const { isOpen, close, row, button } = useOpenable()
  return (
    <div className="entry">
      <button {...button}>
        {snippet ? (
          <>
            <span className="name" dir="auto">
              {snippet.phrase}
            </span>
            <span className="value" dir="auto">
              {snippet.text}
            </span>
          </>
        ) : (
          <>
            <Icon name="snippet" size={20} />
            <span className="name quiet">Add a snippet</span>
          </>
        )}
      </button>
      {isOpen && (
        <HeldRow row={row} label={snippet ? "Snippet" : "New snippet"} close={close}>
          <SnippetForm old={snippet ?? { phrase: "", text: "" }} {...{ settings, keep, close }} />
        </HeldRow>
      )}
    </div>
  )
}

function SnippetForm(props: {
  old: Snippet
  settings: LiveSettings
  /** Whether the list stays as it is, whatever changes. */
  keep: (keeps: boolean) => void
  close: () => void
}) {
  const { old, settings, keep, close } = props
  const say = useNotice()
  const [typed, setTyped] = useState(old)
  const [problem, setProblem] = useState<{ problem: string; field?: keyof Snippet } | null>(null)
  const [busy, run] = useBusy()
  const form = useRef<HTMLFormElement>(null)
  const isNew = !old.phrase
  useEffect(() => {
    if (isNew) form.current!.querySelector("input")!.focus({ preventScroll: true })
  }, [])
  useLayoutEffect(() => {
    keep(true)
    return () => keep(false)
  }, [])
  const attempt = (action: () => Promise<void>) =>
    run(() =>
      action().then(
        // Another one may be open by now.
        () => {
          if (form.current) close()
        },
        (error: unknown) => {
          if (form.current) setProblem({ problem: explain(error) })
          else say({ text: `“${old.phrase || typed.phrase}” wasn’t changed. ${explain(error)}`, failed: true })
        },
      ),
    )
  const { asks, button } = useConfirm(() => attempt(() => settings.removeSnippet(old.phrase)))
  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    const read = readSnippet(typed, settings.getSnippets(), old)
    if ("problem" in read) {
      setProblem(read)
      form.current!.querySelector<HTMLElement>(`[name=${read.field}]`)!.focus()
      return
    }
    void attempt(() => settings.saveSnippet(read.snippet, old.phrase || undefined))
  }
  const problemOf = (field: keyof Snippet) => (problem?.field === field ? problem.problem : null)
  const type = (event: { target: { name: string; value: string } }) =>
    setTyped({ ...typed, [event.target.name]: event.target.value })
  const removes = asks ? "Remove this for good" : "Remove"
  return (
    <form ref={form} className="snippet-form" onSubmit={submit}>
      <Field label="When you say" problem={problemOf("phrase")}>
        {(field) => (
          <input
            {...field}
            name="phrase"
            placeholder="my email address"
            value={typed.phrase}
            onChange={type}
            autoCapitalize="none"
            autoComplete="off"
          />
        )}
      </Field>
      <Field label="Sooth writes" problem={problemOf("text")}>
        {(field) => (
          <textarea {...field} name="text" rows={1} placeholder="you@example.com" value={typed.text} onChange={type} />
        )}
      </Field>
      <p className="problem" role="alert">
        {problem && !problem.field && problem.problem}
      </p>
      <div className="foot">
        <IconButton type="button" icon="close" label="Close without saving" onClick={close} />
        <MouthPlace />
        <div className="tools">
          {!isNew && (
            <IconButton
              type="button"
              icon="trash"
              label={removes}
              className={asks ? "tool only-icon asks" : "tool only-icon"}
              {...button}
            />
          )}
          <IconButton icon="tick" label="Save" disabled={busy} />
        </div>
        <span className="unseen" role="status">
          {asks && "Remove this?"}
        </span>
      </div>
    </form>
  )
}

function AddWord(props: {
  words: string[]
  change: (words: WordsChange) => Promise<unknown>
  typed: string
  type: Dispatch<SetStateAction<string>>
  /** Whether someone is writing in it. It is elsewhere on the page after the window got wider or the phone was turned. */
  writing: RefObject<boolean>
}) {
  const { words, change, typed, type, writing } = props
  const [problem, setProblem] = useState<string | null>(null)
  const add = (event: SubmitEvent) => {
    event.preventDefault()
    const read = readWords(typed, words)
    if ("problem" in read) return setProblem(read.problem)
    if (!read.add.length) return
    setProblem(null)
    type("")
    // Someone may be writing the next one already.
    change(read).catch(() => type((now) => (now.trim() ? `${typed}, ${now}` : typed)))
  }
  return (
    <div className="add-word">
      <form onSubmit={add}>
        <textarea
          dir="auto"
          rows={1}
          aria-label="Add a name or term"
          aria-invalid={problem !== null}
          aria-describedby="word-problem"
          placeholder="Add a name or term"
          value={typed}
          autoFocus={writing.current}
          onFocus={() => (writing.current = true)}
          onBlur={() => (writing.current = false)}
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
      <p id="word-problem" className="problem" role="alert">
        {problem}
      </p>
    </div>
  )
}
