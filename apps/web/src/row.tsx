import type { IconName } from "@sooth/client/icons"
import { useId, type ComponentProps, type ReactNode } from "react"
import { Icon } from "./icon"
import { Link } from "./router"
import { keepInPlace } from "./ui"

interface RowProps {
  icon: IconName
  name: ReactNode
  /** What someone should know before they press it. */
  about?: ReactNode
  /** How it is now. */
  value?: ReactNode
}

function Content({ icon, name, about, value }: RowProps) {
  return (
    <>
      <Icon name={icon} />
      <span className="name">
        {name}
        {about && <span className="about">{about}</span>}
      </span>
      {value && <span className="value">{value}</span>}
    </>
  )
}

/** Rows about the same. The title is for who can't see that they belong together. */
export function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  return (
    <section className="group" aria-labelledby={id}>
      <h2 id={id} className="unseen">
        {title}
      </h2>
      {children}
    </section>
  )
}

/** Groups that are next to other groups in a wide window. */
export const Column = ({ children }: { children: ReactNode }) => <div className="column">{children}</div>

/** With what can be done about it, if anything, at its end. */
export function Row({ children, ...props }: RowProps & { children?: ReactNode }) {
  return (
    <div className="row">
      <Content {...props} />
      {children}
    </div>
  )
}

export function ButtonRow({
  icon,
  name,
  about,
  value,
  ...props
}: RowProps & Omit<ComponentProps<"button">, "name" | "value">) {
  return (
    <button className="row" {...props}>
      <Content {...{ icon, name, about, value }} />
    </button>
  )
}

/** On or off, by a press anywhere on it. */
export function ToggleRow({
  on,
  change,
  ...props
}: Omit<RowProps, "value"> & { on: boolean; change: (on: boolean) => void }) {
  return (
    <label className="row">
      <input className="unseen" type="checkbox" checked={on} onChange={(event) => change(event.target.checked)} />
      <Content {...props} value={<span aria-hidden="true">{on ? "On" : "Off"}</span>} />
    </label>
  )
}

export function LinkRow({ href, ...props }: RowProps & { href: string }) {
  return (
    <Link className="row" href={href}>
      <Content {...props} />
    </Link>
  )
}

/** Opens under its name. */
export function OpenableRow({ children, onClose, ...props }: RowProps & { children: ReactNode; onClose?: () => void }) {
  return (
    <details onToggle={({ currentTarget }) => currentTarget.open || onClose?.()}>
      <summary
        className="row"
        onClick={(event) => {
          event.preventDefault()
          const details = event.currentTarget.parentElement as HTMLDetailsElement
          const { top } = details.getBoundingClientRect()
          details.open = !details.open
          keepInPlace(details, top)
        }}
      >
        <Content {...props} />
      </summary>
      <div className="under">{children}</div>
    </details>
  )
}
