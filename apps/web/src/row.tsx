import type { IconName } from "@sooth/client/icons"
import {
  createContext,
  use,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react"
import { Icon } from "./icon"
import { HeldRow, useWide } from "./one-stone"
import { Link } from "./router"
import { ListScreen, StoneFoot } from "./ui"

const OpenContext = createContext<
  readonly [open: string | null, setOpen: (open: string | null | ((open: string | null) => string | null)) => void]
>(null!)

/** A page of rows of which the stone holds one at a time. */
export function OpenableRows(props: ComponentProps<typeof ListScreen>) {
  return (
    <OpenContext value={useState<string | null>(null)}>
      <ListScreen {...props} />
    </OpenContext>
  )
}

export function useCloseAll() {
  const [, setOpen] = use(OpenContext)
  return () => setOpen(null)
}

/** For whatever closes `row`: the focus goes back to it from what the stone held, and stays where it is otherwise. */
export function leaveHeld(row: RefObject<HTMLElement | null>) {
  if (document.activeElement?.closest(".held")) row.current?.focus({ preventScroll: true })
}

export function useOpenable() {
  const id = useId()
  const [open, setOpen] = use(OpenContext)
  const row = useRef<HTMLButtonElement>(null)
  const isOpen = open === id
  const close = () => {
    leaveHeld(row)
    // Another one may be open by the time that this one has been saved.
    setOpen((open) => (open === id ? null : open))
  }
  useEffect(() => {
    if (!isOpen) return
    const escape = (event: KeyboardEvent) => event.key === "Escape" && close()
    document.addEventListener("keydown", escape)
    return () => document.removeEventListener("keydown", escape)
  }, [isOpen])
  const button = {
    ref: row,
    className: isOpen ? "row on" : "row",
    "aria-expanded": isOpen,
    onClick: () => (isOpen ? close() : setOpen(id)),
  }
  return { isOpen, close, row, button }
}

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
      <Icon name={icon} size={20} />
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

/** On or off, by a press anywhere on it. It smiles while it is on. */
export function ToggleRow({
  on,
  change,
  disabled = false,
  ...props
}: Omit<RowProps, "value"> & { on: boolean; change: (on: boolean) => void; disabled?: boolean }) {
  return (
    <label className="row">
      <input
        className="unseen"
        type="checkbox"
        checked={on}
        disabled={disabled}
        onChange={(event) => change(event.target.checked)}
      />
      <Content {...props} />
      <span className="toggle">
        <svg viewBox="0 0 23 24" aria-hidden="true">
          <path d="M6.5 13.5q5 4.6 10 0" />
        </svg>
      </span>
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

/** The stone opens it. When it `chooses`, the stone's mouth is at what was chosen, and otherwise at the end. */
export function OpenableRow({
  children,
  onClose,
  chooses = false,
  ...props
}: RowProps & { name: string; children: ReactNode; onClose?: () => void; chooses?: boolean }) {
  const { isOpen, close, row, button } = useOpenable()
  const wide = useWide()
  useEffect(() => (isOpen ? onClose : undefined), [isOpen])
  return (
    <div className="entry">
      <button {...button}>
        <Content {...props} />
      </button>
      {isOpen && (
        <HeldRow row={row} label={props.name} close={close} tapCloses className={chooses ? "chooses" : ""}>
          {!wide && (
            <button className="row-name" onClick={close}>
              <Icon name={props.icon} size={20} />
              {props.name}
            </button>
          )}
          <div className="texts">{children}</div>
          {chooses ? wide && <CloseUnseen close={close} /> : <StoneFoot close={close} />}
        </HeldRow>
      )}
    </div>
  )
}

/** For when the stone's mouth is no button, for those who can't press the row again. */
export const CloseUnseen = ({ close }: { close: () => void }) => (
  <button className="close-unseen" onClick={close}>
    Close
  </button>
)
