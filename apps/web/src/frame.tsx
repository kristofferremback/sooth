import { useEffect, useState, type ReactNode } from "react"
import { Mark } from "./mark"
import { Link } from "./router"
import { NoticeContext, type Notice } from "./ui"

/** In the navigation. */
export const PAGES = [
  ["/", "Takes"],
  ["/words", "Words"],
  ["/settings", "Settings"],
] as const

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
              {PAGES.map(([path, name]) => (
                <Link key={path} href={path} aria-current={path === pathname ? "page" : undefined}>
                  {name}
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
