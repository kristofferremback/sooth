import { Api, ApiRequestError, type Visit } from "@sooth/client"
import { LiveSettings } from "@sooth/client/live-settings"
import { toBase64, type Identity } from "@sooth/crypto"
import type { Me, Settings, SettingsPatch, WordsChange } from "@sooth/protocol"
import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react"
import { DeviceApproval } from "./device"
import { deleteKey, loadKey, saveKey } from "./keys"
import { Mark } from "./mark"
import { MakeKey, Unlock } from "./recovery-key"
import { Link, useLocation } from "./router"
import { SettingsScreen } from "./settings"
import { Takes } from "./takes"
import { Failure, Loading, NoticeContext, Screen, type Notice } from "./ui"
import { UsageScreen } from "./usage"
import { SignInFailed, Welcome } from "./welcome"
import { Words } from "./words"

/** In the navigation. */
const PAGES = [
  ["/", "Takes"],
  ["/words", "Words"],
  ["/settings", "Settings"],
] as const

const OTHER_PAGES = ["/device", "/usage"]

type State =
  | { kind: "loading" }
  | { kind: "failed"; error: unknown }
  | { kind: "signedOut"; expired: boolean }
  | { kind: "signedIn"; me: Me; privateKey: CryptoKey | null }

export interface Account {
  api: Api
  me: Me
  privateKey: CryptoKey | null
  settings: Settings
  /** These show the change at once. They reject, with the old value back, when it can't be saved. */
  changeSettings(patch: SettingsPatch): Promise<void>
  changeWords(change: WordsChange): Promise<void>
  unlock(identity: Identity): Promise<void>
  /** Asks the server for the account again. */
  refresh(): Promise<Me>
  signOut(): Promise<void>
}
const AccountContext = createContext<Account | null>(null)
export const useAccount = () => useContext(AccountContext)!

export function App() {
  const { pathname } = useLocation()
  const [state, setState] = useState<State>({ kind: "loading" })
  const [notice, setNotice] = useState<Notice | null>(null)

  const load = async () => {
    setState({ kind: "loading" })
    try {
      const me = await new Api(location.origin, null).me()
      // A browser that won't open its storage is asked for the key, like one that never had it.
      setState({ kind: "signedIn", me, privateKey: await loadKey(me.id).catch(() => null) })
    } catch (error) {
      const signedOut = error instanceof ApiRequestError && error.status === 401
      setState(signedOut ? { kind: "signedOut", expired: false } : { kind: "failed", error })
    }
  }
  const signInError = document.querySelector<HTMLMetaElement>("meta[name=sign-in-error]")
  const needsAccount = OTHER_PAGES.includes(pathname) || PAGES.some(([path]) => path === pathname)
  useEffect(() => {
    if (needsAccount && state.kind === "loading") void load()
  }, [needsAccount])
  useEffect(() => setNotice(null), [pathname])

  const page = (): ReactNode => {
    if (pathname === "/auth/callback" && signInError) {
      const { code, next } = signInError.dataset
      return <SignInFailed code={code!} message={signInError.content} next={next!} />
    }
    if (!needsAccount) {
      return (
        <Screen title="There’s nothing here">
          <p className="inset">The address may be mistyped, or the page has moved.</p>
          <Link className="primary inset" href="/">
            Go to your takes
          </Link>
        </Screen>
      )
    }
    if (state.kind === "loading") return <Loading />
    if (state.kind === "failed") {
      return (
        <main className="inset">
          <Failure error={state.error} retry={load} />
        </main>
      )
    }
    if (state.kind === "signedOut") return <Welcome expired={state.expired} />
    return (
      <SignedIn
        key={state.me.id}
        {...state}
        update={(me, privateKey) => setState({ kind: "signedIn", me, privateKey })}
        lost={(reason) => (reason === "signed_out" ? setState({ kind: "signedOut", expired: true }) : void load())}
        startOver={load}
      >
        <Page pathname={pathname} />
      </SignedIn>
    )
  }

  const hasNav = state.kind === "signedIn" && state.me.publicKey !== null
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
        {page()}
        <NoticeBar notice={notice} close={() => setNotice(null)} />
      </div>
    </NoticeContext>
  )
}

function Page({ pathname }: { pathname: string }) {
  const { me, privateKey } = useAccount()
  // A device waiting for an answer comes first: its code expires.
  if (pathname === "/device") return <DeviceApproval />
  if (!me.publicKey) return <MakeKey />
  if (pathname === "/words") return <Words />
  if (pathname === "/settings") return <SettingsScreen />
  if (pathname === "/usage") return <UsageScreen />
  return privateKey ? <Takes privateKey={privateKey} /> : <Unlock publicKey={me.publicKey} />
}

function SignedIn(props: {
  me: Me
  privateKey: CryptoKey | null
  update(me: Me, privateKey: CryptoKey | null): void
  lost: Visit["lost"]
  startOver(): Promise<void>
  children: ReactNode
}) {
  const { me, privateKey, update, lost, startOver, children } = props
  const api = useMemo(() => new Api(location.origin, null, { userId: me.id, lost }), [])
  const live = useMemo(() => new LiveSettings(api, me.settings), [])
  const account: Account = {
    api,
    me,
    privateKey,
    settings: useSyncExternalStore(live.subscribe, live.get),
    changeSettings: live.change,
    changeWords: live.changeWords,
    async unlock(identity) {
      // A browser that won't keep the key can still use it until the page closes, and asks for it again after that.
      await saveKey(me.id, identity.privateKey).catch(() => {})
      update({ ...me, publicKey: toBase64(identity.publicKey) }, identity.privateKey)
    },
    async refresh() {
      const latest = await api.me()
      update(latest, privateKey)
      return latest
    },
    async signOut() {
      await api.logout().catch((error: unknown) => {
        // Then this account is signed out already, and another one may be signed in.
        const gone = error instanceof ApiRequestError && (error.status === 401 || error.code === "account_changed")
        if (!gone) throw error
      })
      await deleteKey(me.id)
      await startOver()
    },
  }
  return <AccountContext value={account}>{children}</AccountContext>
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
