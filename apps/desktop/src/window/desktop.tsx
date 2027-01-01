import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react"
import type { DesktopState, Modifier, Shortcut, WindowBridge } from "../shared"

export const sooth = (window as unknown as { sooth: WindowBridge }).sooth

let state = await sooth.state()
document.documentElement.dataset.platform = state.platform
const listeners = new Set<() => void>()
sooth.onState((latest) => {
  state = latest
  for (const listener of listeners) listener()
})
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const DesktopContext = createContext(state)
/** How things are on this computer. */
export const useDesktop = () => useContext(DesktopContext)

export function Desktop({ children }: { children: ReactNode }) {
  return <DesktopContext value={useSyncExternalStore(subscribe, (): DesktopState => state)}>{children}</DesktopContext>
}

const MAC_NAMES: Record<Modifier, string> = {
  fn: "fn",
  control: "⌃ control",
  option: "⌥ option",
  shift: "⇧ shift",
  command: "⌘ command",
}
const LINUX_NAMES: Record<Modifier, string> = {
  fn: "Fn",
  control: "Ctrl",
  option: "Alt",
  shift: "Shift",
  command: "Super",
}

export function Keys({ shortcut: { modifiers, key } }: { shortcut: Shortcut }) {
  const names = useDesktop().platform === "mac" ? MAC_NAMES : LINUX_NAMES
  return (
    <span className="keys">
      {[...modifiers.map((modifier) => names[modifier]), ...(key ? [key.name] : [])].map((name) => (
        <kbd key={name}>{name}</kbd>
      ))}
    </span>
  )
}
