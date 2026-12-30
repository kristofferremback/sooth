import type { IconName } from "@sooth/client/icons"
import { useEffect, useState, type ReactNode } from "react"
import { Icon } from "./icon"
import { Mark } from "./mark"
import { Link } from "./router"
import { NoticeContext, type Notice } from "./ui"

/** In the navigation. */
export const PAGES = [
  ["/", "History", "history"],
  ["/words", "Words", "words"],
  ["/settings", "Settings", "settings"],
] as const satisfies [string, string, IconName][]

/** What is around every page: the navigation, for someone who is signed in, and what the app has to say. */
export function Frame({ pathname, hasNav, children }: { pathname: string; hasNav: boolean; children: ReactNode }) {
  const [notice, setNotice] = useState<Notice | null>(null)
  useEffect(() => setNotice(null), [pathname])
  return (
    <NoticeContext value={setNotice}>
      <div className="app">
        <header>
          <Link className="brand" href="/" aria-label="Sooth">
            <Mark expression={notice && !notice.failed ? "written" : "rest"} />
            <span>Sooth</span>
          </Link>
          {hasNav && (
            <nav>
              {PAGES.map(([path, name, icon]) => (
                <Link key={path} href={path} aria-current={path === pathname ? "page" : undefined}>
                  <Icon name={icon} />
                  <span>{name}</span>
                  <svg className="smile" width="16" height="5" viewBox="0 0 16 5" aria-hidden="true">
                    <path d="M1.5 1q6.5 4 13 0" />
                  </svg>
                </Link>
              ))}
            </nav>
          )}
        </header>
        {children}
        <NoticeBar notice={notice} close={() => setNotice(null)} />
      </div>
    </NoticeContext>
  )
}

function NoticeBar({ notice, close }: { notice: Notice | null; close: () => void }) {
  useEffect(() => {
    // Failures stay until something else happens.
    if (!notice || notice.failed) return
    const timer = setTimeout(close, notice.undo ? 10_000 : 3_000)
    return () => clearTimeout(timer)
  }, [notice])
  return (
    <div className="notice" role="status">
      {notice && (
        <p>
          <span>{notice.text}</span>
          {(notice.undo || notice.failed) && (
            <button
              onClick={() => {
                close()
                notice.undo?.()
              }}
            >
              {notice.undo ? "Undo" : "Close"}
            </button>
          )}
        </p>
      )}
    </div>
  )
}
