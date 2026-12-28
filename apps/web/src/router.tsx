import { useSyncExternalStore, type ComponentProps } from "react"

const NAVIGATED = "sooth:navigated"

function subscribe(changed: () => void) {
  window.addEventListener("popstate", changed)
  window.addEventListener(NAVIGATED, changed)
  return () => {
    window.removeEventListener("popstate", changed)
    window.removeEventListener(NAVIGATED, changed)
  }
}

export function useLocation(): URL {
  return new URL(useSyncExternalStore(subscribe, () => location.href))
}

export function navigate(to: string, { replace = false } = {}): void {
  if (replace) history.replaceState(null, "", to)
  else history.pushState(null, "", to)
  window.scrollTo(0, 0)
  window.dispatchEvent(new Event(NAVIGATED))
}

export function Link({ href, ...props }: ComponentProps<"a"> & { href: string }) {
  return (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigate(href)
      }}
    />
  )
}
