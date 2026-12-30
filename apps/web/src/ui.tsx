import { ApiRequestError, TakeError } from "@sooth/client"
import type { IconName } from "@sooth/client/icons"
import { WHY_NOT_AGAIN } from "@sooth/client/runs"
import { WORDS_MAX } from "@sooth/protocol"
import {
  Component,
  createContext,
  useContext,
  useEffect,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react"
import { Icon } from "./icon"
import { Stone } from "./stone"

const UNREACHABLE = "Can’t reach Sooth. Check your connection and try again."

/** What went wrong and what to do, for anything a request or the browser can throw. */
export function explain(error: unknown): string {
  if (error instanceof ApiRequestError) {
    if (error.code === "too_many_words") return `There’s no room for more than ${WORDS_MAX} words. Remove one first.`
    if (error.code === "account_changed") return "This browser is signed in to another account now."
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
  undo?: () => void
}
export const NoticeContext = createContext<(notice: Notice) => void>(() => {})
export const useNotice = () => useContext(NoticeContext)

/** For when the button that was pressed goes away with what it removed. */
export const focusHeading = () => document.querySelector("h1")?.focus({ preventScroll: true })

let firstScreen = true

/** One page. Its heading takes the focus whenever it changes, except when the browser has just loaded it. */
export function Screen({
  title,
  hideTitle = false,
  mark,
  children,
}: {
  title: string
  hideTitle?: boolean
  mark?: ReactNode
  children?: ReactNode
}) {
  useEffect(() => {
    document.title = title === "Sooth" ? title : `${title} – Sooth`
    if (!firstScreen) focusHeading()
    firstScreen = false
  }, [title])
  return (
    <main>
      {mark}
      <h1 tabIndex={-1} className={hideTitle ? "unseen" : "inset"}>
        {title}
      </h1>
      {children}
    </main>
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

/** Acts on the second press. A double click counts as one, and so does holding Enter. */
export function ConfirmButton({
  icon,
  label,
  question,
  name,
  action,
}: {
  /** In the place of the label, until it asks. */
  icon?: IconName
  label: string
  question: string
  /** What it acts on, for screen readers. */
  name?: string
  action: () => Promise<void>
}) {
  const [armed, setArmed] = useState(false)
  const [busy, run] = useBusy()
  useTimeout(armed && !busy, 5_000, () => setArmed(false))
  return (
    <button
      className={armed ? "tool danger" : icon ? "tool only-icon" : "tool"}
      title={icon && !armed ? label : undefined}
      disabled={busy}
      onKeyDown={(event) => event.repeat && event.key === "Enter" && event.preventDefault()}
      onClick={(event) => {
        if (!armed) setArmed(true)
        else if (event.detail < 2) void run(action).finally(() => setArmed(false))
      }}
    >
      {icon && !armed && <Icon name={icon} />}
      <span className={icon && !armed ? "unseen" : undefined} aria-live="polite">
        {armed ? question : label}
      </span>
      {name && <span className="unseen"> {name}</span>}
    </button>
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
