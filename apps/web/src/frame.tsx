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

/** The history, with the cursor in its search field. */
export const SEARCH = "/#search"

/** What is around every page: the navigation, for someone who is signed in, and what the app has to say. */
export function Frame({ pathname, hasNav, children }: { pathname: string; hasNav: boolean; children: ReactNode }) {
  const [notice, setNotice] = useState<Notice | null>(null)
  useEffect(() => setNotice(null), [pathname])
  return (
    <NoticeContext value={setNotice}>
      <div className={hasNav ? "app has-nav" : "app"}>
        {hasNav ? (
          <nav>
            <span className="brand" aria-hidden="true">
              <Mark size={28} />
              Sooth
            </span>
            {PAGES.map(([path, name, icon]) => (
              <Link key={path} href={path} title={name} aria-current={path === pathname ? "page" : undefined}>
                <Icon name={icon} />
                <span className="unseen">{name}</span>
              </Link>
            ))}
            {pathname !== "/" && (
              <Link className="find" href={SEARCH} title="Search">
                <Icon name="search" size={22} />
                <span className="unseen">Search</span>
              </Link>
            )}
          </nav>
        ) : (
          <header>
            <Link className="brand" href="/" aria-label="Sooth">
              <Mark size={28} />
              <span>Sooth</span>
            </Link>
          </header>
        )}
        <div className="page">{children}</div>
        <NoticeBar notice={notice} close={() => setNotice(null)} />
      </div>
    </NoticeContext>
  )
}

function NoticeBar({ notice, close }: { notice: Notice | null; close: () => void }) {
  useEffect(() => {
    // Failures stay until something else happens.
    if (!notice || notice.failed) return
    const timer = setTimeout(close, 3_000)
    return () => clearTimeout(timer)
  }, [notice])
  return (
    <div className="notice" role="status">
      {notice && (
        <p className={notice.unseen ? "unseen" : undefined}>
          <span>{notice.text}</span>
          {notice.failed && <button onClick={close}>Close</button>}
        </p>
      )}
    </div>
  )
}
