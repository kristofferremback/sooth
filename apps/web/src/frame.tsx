import type { IconName } from "@sooth/client/icons"
import { useEffect, useState, type ReactNode } from "react"
import { Icon } from "./icon"
import { Perch, WithStone } from "./one-stone"
import { Link } from "./router"
import { NoticeContext, type Notice } from "./ui"

/** In the navigation. The last one is also where the pages are that aren't in it. */
export const PAGES = [
  ["/app", "History", "history"],
  ["/app/words", "Words", "words"],
  ["/app/settings", "Settings", "settings"],
] as const satisfies [string, string, IconName][]

/** The history, with the cursor in its search field. */
export const SEARCH = "/app#search"

/** What is around every page: the navigation, for someone who is signed in, and what the app has to say. */
export function Frame({
  pathname,
  hasNav,
  menu,
  update,
  children,
}: {
  pathname: string
  hasNav: boolean
  /** What is at the top where the navigation isn't, in place of the name. */
  menu?: ReactNode
  /** Tells about a newer version of an app. */
  update?: ReactNode
  children: ReactNode
}) {
  const [notice, setNotice] = useState<Notice | null>(null)
  useEffect(() => setNotice(null), [pathname])
  const here = PAGES.find(([path]) => path === pathname) ?? PAGES.at(-1)!
  return (
    <NoticeContext value={setNotice}>
      <WithStone className={hasNav ? "app has-nav" : "app"} at={pathname}>
        {hasNav ? (
          <nav>
            <svg className="dock" aria-hidden="true">
              <path />
            </svg>
            <span className="brand" aria-hidden="true">
              Sooth
            </span>
            {PAGES.map(([path, name, icon]) => (
              <Link
                key={path}
                className={path === here[0] ? "tab here" : "tab"}
                href={path}
                aria-current={path === pathname ? "page" : undefined}
              >
                <Icon name={icon} />
                <span>{name}</span>
              </Link>
            ))}
            {pathname !== "/app" && (
              <Link className="find" href={SEARCH}>
                <Icon name="search" />
                <span className="unseen">Search</span>
              </Link>
            )}
            {update}
            <Perch />
          </nav>
        ) : (
          <header>
            {menu || (
              <>
                <Link className="brand" href="/app">
                  Sooth
                </Link>
                {update}
                <Perch />
              </>
            )}
          </header>
        )}
        <div id="page" className="page">
          {children}
        </div>
        <NoticeBar notice={notice} close={() => setNotice(null)} />
      </WithStone>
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
