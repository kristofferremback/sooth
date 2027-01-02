import { ApiRequestError, TakeError } from "@sooth/client"
import { explainOwn } from "@sooth/client/gateway"
import type { IconName } from "@sooth/client/icons"
import { WHY_NOT_AGAIN } from "@sooth/client/runs"
import { EXAMPLES_MAX, SNIPPETS_MAX, WORDS_MAX } from "@sooth/protocol"
import {
  Component,
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react"
import { Icon } from "./icon"
import { MouthPlace, Perch, useChewing, useWatched } from "./one-stone"

const UNREACHABLE = "Can’t reach Sooth. Check your connection and try again."

/** What went wrong and what to do, for anything a request or the browser can throw. */
export function explain(error: unknown): string {
  const own = explainOwn(error)
  if (own) return own
  if (error instanceof ApiRequestError) {
    if (error.code === "too_many_words") return `There’s no room for more than ${WORDS_MAX} words. Remove one first.`
    if (error.code === "too_many_snippets") return `There’s room for ${SNIPPETS_MAX} snippets. Remove one first.`
    if (error.code === "too_many_examples") return `There’s room for ${EXAMPLES_MAX} pins. Unpin one first.`
    if (error.code === "prompt_too_long") return "That prompt is too long to save. Make it shorter."
    if (error.code === "account_changed") return "This browser is signed in to another account now."
    if (error.code === "not_deleted") return "Your account isn’t deleted yet. Try again in a moment."
    if (error.status === null) return UNREACHABLE
    if (error.status === 404) return "That’s already gone. Reload the page to see what’s left."
  }
  if (error instanceof TakeError || error instanceof ApiRequestError) {
    const why = error.code === "unreachable" ? UNREACHABLE : WHY_NOT_AGAIN[error.code]
    if (why) return why
  }
  if (error instanceof DOMException && error.name === "NotSupportedError") {
    return "This browser is too old to encrypt recordings. Update it and try again."
  }
  return "Something went wrong. Try again in a moment."
}

export interface Notice {
  text: string
  failed?: boolean
  /** Only read out: whoever can see the page knows already. */
  unseen?: boolean
}
export const NoticeContext = createContext<(notice: Notice) => void>(() => {})
export const useNotice = () => useContext(NoticeContext)

/** For when the button that was pressed goes away with what it removed. */
export const focusHeading = () => document.querySelector("h1")?.focus({ preventScroll: true })

/** Of several it is the last. */
const held = () => [...document.querySelectorAll<HTMLElement>("main .held")].at(-1)
export const focusHeld = () => held()?.focus({ preventScroll: true })

/** Gives what the stone holds, or without that the page, the focus when what had it is gone. */
function useFocusStays() {
  const last = useRef<Node>(null)
  useEffect(() => {
    const focused = ({ target }: FocusEvent) => (last.current = target as Node)
    document.addEventListener("focusin", focused)
    return () => document.removeEventListener("focusin", focused)
  }, [])
  useEffect(() => {
    if (document.activeElement === document.body && last.current?.isConnected === false) {
      if (held()) focusHeld()
      else focusHeading()
    }
  })
}

let firstScreen = true

export const titleOf = (heading: string) => (heading === "Sooth" ? heading : `${heading} – Sooth`)

/** The heading takes the focus whenever the page changes, except when the browser has just loaded it. */
export function Title({ children: title, hidden = false }: { children: string; hidden?: boolean }) {
  useEffect(() => {
    document.title = titleOf(title)
    if (!firstScreen) focusHeading()
    firstScreen = false
  }, [title])
  return (
    <h1 tabIndex={-1} className={hidden ? "unseen" : undefined}>
      {title}
    </h1>
  )
}

/** A page to read, or to fill in. */
export function Screen({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <main className="paper">
      <Title>{title}</Title>
      {children}
    </main>
  )
}

/** A page of rows, which fills the window. The stone opens them: beside the list where there is room, and else in it. */
export function ListScreen(props: {
  title: string
  className?: string
  /** A field that stays when the list is scrolled. */
  top?: ReactNode
  children: ReactNode
}) {
  const { title, className = "", top, children } = props
  const list = useRef<HTMLDivElement>(null)
  const lines = useRef<HTMLDivElement>(null)
  useWatched(list, lines)
  useFocusStays()
  return (
    <main className={`split ${className}`}>
      {top}
      <div ref={list} className="list">
        <div ref={lines} className="lines">
          <Title hidden>{title}</Title>
          {children}
        </div>
      </div>
      <div className="column">
        <Perch />
      </div>
    </main>
  )
}

/** The end of what the stone holds, with its mouth. That closes it when it can be closed. */
export function StoneFoot(props: { children?: ReactNode; tools?: ReactNode; close?: () => void }) {
  return (
    <div className="foot">
      <div className="when">{props.children}</div>
      <MouthPlace close={props.close} />
      {props.tools && <div className="tools">{props.tools}</div>}
    </div>
  )
}

/** Most loading is over before anyone needs to be told about it. */
function useLate() {
  const [late, setLate] = useState(false)
  useTimeout(!late, 400, () => setLate(true))
  return late
}

/** The stone chews while something loads. */
export function Loading({ children = "Loading" }: { children?: string }) {
  useChewing(useLate())
  return (
    <p className="unseen" role="status">
      {children}
    </p>
  )
}

/** For a page that isn't there yet, with the navigation or `alone`. */
export function LoadingScreen({ alone = false }: { alone?: boolean }) {
  if (alone) {
    return (
      <main className="alone">
        <Loading />
      </main>
    )
  }
  return (
    <main className="split">
      <Loading />
      <div className="list" />
      <div className="column">
        <Perch />
      </div>
    </main>
  )
}

export function Failure({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="failure" role="alert">
      <p>{explain(error)}</p>
      <button className="tool" onClick={retry}>
        Try again
      </button>
    </div>
  )
}

const loaded = new WeakMap<() => Promise<unknown>, unknown>()

/** With `keeps` it shows what the same `load` gave last until that has answered again. */
export function useLoad<T>(load: () => Promise<T>, { keeps = false } = {}) {
  const [state, setState] = useState<{ data?: T; error?: unknown }>({
    data: keeps ? (loaded.get(load) as T | undefined) : undefined,
  })
  const reload = () =>
    load().then(
      (data) => {
        if (keeps) loaded.set(load, data)
        setState({ data })
      },
      (error: unknown) => setState(({ data }) => ({ data, error })),
    )
  useEffect(() => void reload(), [])
  return { ...state, reload }
}

/** Keeps a second press from starting while the first is still going. */
export function useBusy() {
  const [busy, setBusy] = useState(false)
  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    try {
      await action()
    } finally {
      setBusy(false)
    }
  }
  return [busy, run] as const
}

/** Runs when someone comes back to this window, or gets back online. */
export function useReturn(returned: () => void) {
  useEffect(() => {
    const visible = () => document.visibilityState === "visible" && returned()
    window.addEventListener("focus", returned)
    window.addEventListener("online", returned)
    document.addEventListener("visibilitychange", visible)
    return () => {
      window.removeEventListener("focus", returned)
      window.removeEventListener("online", returned)
      document.removeEventListener("visibilitychange", visible)
    }
  })
}

const useTimeout = (active: boolean, ms: number, done: () => void) =>
  useEffect(() => {
    if (!active) return
    const timer = setTimeout(done, ms)
    return () => clearTimeout(timer)
  }, [active])

function useCopy(text: string) {
  const say = useNotice()
  const [copied, setCopied] = useState(false)
  useTimeout(copied, 2_000, () => setCopied(false))
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      () => say({ text: "That couldn’t be copied. Select the text and copy it yourself.", failed: true }),
    )
  return [copied, copy] as const
}

export function CopyButton({ text, label, look = "tool" }: { text: string; label: string; look?: string }) {
  const [copied, copy] = useCopy(text)
  return (
    <button className={look} onClick={copy}>
      <span aria-live="polite">{copied ? "Copied" : label}</span>
    </button>
  )
}

export function CopyIcon({ text }: { text: string }) {
  const [copied, copy] = useCopy(text)
  const label = copied ? "Copied" : "Copy"
  return (
    <button className={copied ? "tool only-icon done" : "tool only-icon"} title={label} onClick={copy}>
      <Icon name={copied ? "tick" : "copy"} />
      <span className="unseen" aria-live="polite">
        {label}
      </span>
    </button>
  )
}

/** For a terminal, or for a file. */
export function Command({ children }: { children: string }) {
  return (
    <div className="command">
      <pre>
        <code>{children}</code>
      </pre>
      <CopyIcon text={children} />
    </div>
  )
}

/** The label is for who can't see the icon, and shows under the pointer. */
export function IconButton({ icon, label, ...props }: { icon: IconName; label: string } & ComponentProps<"button">) {
  return (
    <button className="tool only-icon" title={label} aria-label={label} {...props}>
      <Icon name={icon} />
    </button>
  )
}

/** For what acts on the second press. A double click counts as one, and a press anywhere else takes it back. */
export function useConfirm(action: () => Promise<unknown>) {
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  useTimeout(armed, 5_000, () => setArmed(false))
  useEffect(() => {
    if (!armed) return
    const elsewhere = ({ target }: PointerEvent) => ref.current!.contains(target as Node) || setArmed(false)
    document.addEventListener("pointerdown", elsewhere)
    return () => document.removeEventListener("pointerdown", elsewhere)
  }, [armed])
  const button = {
    ref,
    disabled: busy,
    // Holding the key down would be the second press.
    onKeyDown: (event: KeyboardEvent) => event.repeat && event.key === "Enter" && event.preventDefault(),
    onClick: (event: MouseEvent) => {
      if (!armed) return setArmed(true)
      if (event.detail > 1) return
      setArmed(false)
      setBusy(true)
      void action().finally(() => setBusy(false))
    },
  }
  return { asks: armed || busy, button }
}

/** The second press is in the same place, on a wastebasket. Without an icon the words change. */
export function ConfirmButton({
  icon,
  label,
  question,
  name,
  action,
}: {
  icon?: IconName
  label: string
  question: string
  /** What it acts on, for screen readers. */
  name?: string
  action: () => Promise<unknown>
}) {
  const { asks, button } = useConfirm(action)
  const text = asks ? question : label
  return (
    <button
      className={`tool${icon ? " only-icon" : ""}${asks ? " asks" : ""}`}
      title={icon ? text : undefined}
      {...button}
    >
      {icon && <Icon name={asks ? "trash" : icon} />}
      <span className={icon ? "unseen" : undefined} aria-live="polite">
        {text}
      </span>
      {name && <span className="unseen"> {name}</span>}
    </button>
  )
}

/** The selected one of a few has the stone's mouth. */
export function Option<T extends string>(props: {
  group: string
  option: { id: T; name: string; description?: string; way?: { icon: IconName; aloud: string } }
  value: T
  onChange: (value: T) => void
}) {
  const { group, option, value, onChange } = props
  const { id, name, description, way } = option
  return (
    <label className="option">
      <input className="unseen" type="radio" name={group} checked={id === value} onChange={() => onChange(id)} />
      {way && <Icon name={way.icon} size={20} />}
      <span className="name">
        {name}
        {way && <span className="unseen">{way.aloud}</span>}
        {description && <span className="about">{description}</span>}
      </span>
      <MouthPlace on={id === value} />
    </label>
  )
}

/** One of a few, next to each other. */
export function Switch<T extends string>(props: {
  label: string
  options: readonly { id: T; name: string }[]
  value: T
  onChange: (value: T) => void
}) {
  const name = useId()
  return (
    <div className="switch" role="radiogroup" aria-label={props.label}>
      {props.options.map((option) => (
        <Option key={option.id} group={name} option={option} value={props.value} onChange={props.onChange} />
      ))}
    </div>
  )
}

/** A field with its problem underneath, read out together. */
export function Field({
  label,
  problem,
  children,
}: {
  label: string
  problem: string | null
  children: (props: { id: string; dir: "auto"; "aria-invalid": boolean; "aria-describedby": string }) => ReactNode
}) {
  const id = label.toLowerCase().replaceAll(/\W+/g, "-")
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({ id, dir: "auto", "aria-invalid": problem !== null, "aria-describedby": `${id}-problem` })}
      <p id={`${id}-problem`} className="problem" role="alert">
        {problem}
      </p>
    </div>
  )
}

export class CrashGuard extends Component<{ children: ReactNode }, { crashed: boolean }> {
  override state = { crashed: false }
  static getDerivedStateFromError = () => ({ crashed: true })
  override render() {
    if (!this.state.crashed) return this.props.children
    return (
      <main className="paper">
        <h1>Sooth stopped working</h1>
        <p>What you’ve said is safe on the server.</p>
        <button className="primary" onClick={() => location.reload()}>
          Reload
        </button>
      </main>
    )
  }
}

/** With its title beside it, where there is room. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="setting" aria-label={title}>
      <h2>{title}</h2>
      <div>{children}</div>
    </section>
  )
}

/** Every pebble is worn a little differently, and always the same way: how its corners are rounded. */
export function wear(text: string, size: number): string {
  let hash = 7
  for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  const corner = (index: number, part: number) =>
    `${(size * part * (0.86 + (((hash >> (index * 4)) & 15) / 15) * 0.3)).toFixed(1)}px`
  const across = [corner(0, 1), corner(1, 1), corner(2, 0.95), corner(3, 0.95)]
  const down = [corner(4, 1.22), corner(5, 1.22), corner(1, 0.72), corner(3, 0.72)]
  return `${across.join(" ")} / ${down.join(" ")}`
}
