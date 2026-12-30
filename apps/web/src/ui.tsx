import { ApiRequestError, TakeError } from "@sooth/client"
import type { IconName } from "@sooth/client/icons"
import { WHY_NOT_AGAIN } from "@sooth/client/runs"
import { SNIPPETS_MAX, WORDS_MAX } from "@sooth/protocol"
import {
  Component,
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react"
import { Icon } from "./icon"
import { Mark } from "./mark"
import { Stone } from "./stone"

const UNREACHABLE = "Can’t reach Sooth. Check your connection and try again."

/** What went wrong and what to do, for anything a request or the browser can throw. */
export function explain(error: unknown): string {
  if (error instanceof ApiRequestError) {
    if (error.code === "too_many_words") return `There’s no room for more than ${WORDS_MAX} words. Remove one first.`
    if (error.code === "too_many_snippets") return `There’s room for ${SNIPPETS_MAX} snippets. Remove one first.`
    if (error.code === "account_changed") return "This browser is signed in to another account now."
    if (error.code === "not_deleted") return "Your account isn’t deleted yet. Try again in a moment."
    if (error.status === null) return UNREACHABLE
    if (error.status === 404) return "That’s already gone. Reload the page to see what’s left."
  }
  if (error instanceof TakeError) {
    const why = error.code === "unreachable" ? UNREACHABLE : WHY_NOT_AGAIN[error.code]
    if (why) return why
  }
  if (error instanceof DOMException && error.name === "NotSupportedError") {
    return "This browser is too old to keep recordings locked. Update it and try again."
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

/** The one beside or under the list. A text that is open in the list isn't one. */
const stone = () => document.querySelector<HTMLElement>("main > .held")
export const focusStone = () => stone()?.focus({ preventScroll: true })

/** Gives the stone, or without one the page, the focus when what had it is gone. */
export function useFocusStays() {
  const last = useRef<Node>(null)
  useEffect(() => {
    const focused = ({ target }: FocusEvent) => (last.current = target as Node)
    document.addEventListener("focusin", focused)
    return () => document.removeEventListener("focusin", focused)
  }, [])
  useEffect(() => {
    if (document.activeElement === document.body && last.current?.isConnected === false) {
      if (stone()) focusStone()
      else focusHeading()
    }
  })
}

/** When what is around `element` has changed: it stays where it was, or as near to that as all of it can be seen. */
export function keepInPlace(element: HTMLElement, top: number) {
  const sheet = element.closest(".sheet")
  if (!sheet) return
  const [now, room] = [element.getBoundingClientRect(), sheet.getBoundingClientRect()]
  sheet.scrollTop += now.top - Math.max(room.top, Math.min(top, room.bottom - now.height - 8))
}

let firstScreen = true

/**
 * One page. Its heading takes the focus whenever it changes, except when the browser has just loaded it. A page with a
 * stone fills the window: the stone at the bottom holds what matters most, and the rest is above it, ending at the stone
 * or starting `fromTop`. In a wide window the stone can be `beside` it.
 */
export function Screen({
  title,
  hideTitle = false,
  mark,
  stone,
  beside = false,
  fromTop = false,
  children,
}: {
  title: string
  hideTitle?: boolean
  mark?: ReactNode
  stone?: ReactNode
  beside?: boolean
  fromTop?: boolean
  children?: ReactNode
}) {
  useEffect(() => {
    document.title = title === "Sooth" ? title : `${title} – Sooth`
    if (!firstScreen) focusHeading()
    firstScreen = false
  }, [title])
  const heading = (
    <h1 tabIndex={-1} className={hideTitle ? "unseen" : undefined}>
      {title}
    </h1>
  )
  if (stone === undefined) {
    return (
      <main className="sheet">
        {mark}
        {heading}
        {children}
      </main>
    )
  }
  return (
    <main className={`split${beside ? " beside" : ""}${fromTop ? " from-top" : ""}`}>
      {children && (
        <div className="sheet">
          <div className="lines-up">
            {heading}
            {children}
          </div>
        </div>
      )}
      {stone && (
        <section className="held" tabIndex={-1} aria-label={children ? "In the stone" : undefined}>
          {!children && heading}
          {stone}
        </section>
      )}
    </main>
  )
}

const WIDE = matchMedia("(min-width: 760px)")
const onWide = (changed: () => void) => {
  WIDE.addEventListener("change", changed)
  return () => WIDE.removeEventListener("change", changed)
}
/** Whether there is room for the stone beside the rest. The styles ask the same. */
export const useWide = () => useSyncExternalStore(onWide, () => WIDE.matches)

/** The end of what the stone holds, with its mouth. */
export function StoneFoot(props: { chewing?: boolean; children?: ReactNode; tools?: ReactNode }) {
  const size = useWide() ? 150 : 84
  return (
    <div className="foot">
      <span className="mouth-place">
        {props.chewing ? <Stone expression="chewing" size={size} /> : <Mark size={size} />}
      </span>
      <div className="when">{props.children}</div>
      {props.tools && <div className="tools">{props.tools}</div>}
    </div>
  )
}

export function Loading({ children = "Loading" }: { children?: string }) {
  return (
    <p className="loading inset" role="status">
      <Stone expression="chewing" size={44} />
      <span className="unseen">{children}</span>
    </p>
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

export function useLoad<T>(load: () => Promise<T>) {
  const [state, setState] = useState<{ data?: T; error?: unknown }>({})
  const reload = () =>
    load().then(
      (data) => setState({ data }),
      (error: unknown) => setState({ error }),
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

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, copy] = useCopy(text)
  return (
    <button className="tool" onClick={copy}>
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

/** One of a few, next to each other. */
export function Switch<T extends string>(props: {
  label: string
  options: readonly { id: T; name: string; description?: string }[]
  value: T
  onChange: (value: T) => void
}) {
  const name = useId()
  return (
    <div className="switch" role="radiogroup" aria-label={props.label}>
      {props.options.map((option) => (
        <label key={option.id} title={option.description}>
          <input
            className="unseen"
            type="radio"
            name={name}
            checked={option.id === props.value}
            onChange={() => props.onChange(option.id)}
          />
          {option.name}
        </label>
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
  children: (props: { id: string; "aria-invalid": boolean; "aria-describedby": string }) => ReactNode
}) {
  const id = label.toLowerCase().replaceAll(/\W+/g, "-")
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({ id, "aria-invalid": problem !== null, "aria-describedby": `${id}-problem` })}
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
      <main className="app">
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
