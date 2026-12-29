import { Api, ApiRequestError, openRecording, type Visit } from "@sooth/client"
import { LiveAccount } from "@sooth/client/live-account"
import { identityFromRecoveryKey, toBase64, type Identity } from "@sooth/crypto"
import type { Me, RecordingSummary } from "@sooth/protocol"
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react"
import { AccountDeleted, DeleteAccount } from "./delete-account"
import { DeviceApproval } from "./device"
import { deleteKey, loadKey, saveKey } from "./keys"
import { Mark } from "./mark"
import { canUsePasskeys } from "./passkey"
import { Privacy } from "./privacy"
import { MakeKey, OfferPasskey, SaveKeyAgain, Unlock } from "./recovery-key"
import { Link, useLocation } from "./router"
import { SettingsScreen } from "./settings"
import { Takes } from "./takes"
import { Transparency } from "./transparency"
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

const OTHER_PAGES = ["/device", "/usage", "/delete-account", "/recovery-key"]

type State =
  | { kind: "loading" }
  | { kind: "failed"; error: unknown }
  | { kind: "signedOut"; expired: boolean }
  | { kind: "signedIn"; me: Me; unlocked: Key | null }
  | { kind: "deleted" }

export interface Key {
  recoveryKey: string
  identity: Identity
}

export interface Account {
  api: Api
  me: Me
  /** Null in a browser that was never given it. */
  key: Key | null
  /** Null without the key, and until the server has answered. */
  live: LiveAccount | null
  unlock(key: Key): Promise<void>
  /** Asks the server for the account again. */
  refresh(): Promise<Me>
  signOut(): Promise<void>
  deleteAccount(): Promise<void>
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
      setState({ kind: "signedIn", me, unlocked: await storedKey(me).catch(() => null) })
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
    if (pathname === "/transparency") return <Transparency />
    if (pathname === "/privacy") return <Privacy />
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
    if (state.kind === "deleted") return <AccountDeleted />
    return (
      <SignedIn
        key={state.me.id}
        me={state.me}
        unlocked={state.unlocked}
        update={(me, unlocked) => setState({ kind: "signedIn", me, unlocked })}
        lost={(reason) => {
          if (reason !== "signed_out") return void load()
          // Deleting the account ends the sign-in too.
          setState((state) => (state.kind === "deleted" ? state : { kind: "signedOut", expired: true }))
        }}
        startOver={load}
        deleted={() => setState({ kind: "deleted" })}
        pathname={pathname}
      />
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

async function storedKey(me: Me): Promise<Key | null> {
  const recoveryKey = await loadKey(me.id)
  if (!recoveryKey) return null
  const identity = await identityFromRecoveryKey(recoveryKey)
  return toBase64(identity.publicKey) === me.publicKey ? { recoveryKey, identity } : null
}

function Page(props: { pathname: string; error: unknown; retry: () => void; offer: { close(): void } | null }) {
  const { pathname, error, retry, offer } = props
  const { me, key, live } = useAccount()
  // A device waiting for an answer comes first: its code expires.
  if (pathname === "/device") return <DeviceApproval />
  if (pathname === "/delete-account") return <DeleteAccount />
  if (!me.publicKey) return <MakeKey />
  if (offer) return <OfferPasskey close={offer.close} />
  if (pathname === "/usage") return <UsageScreen />
  if (pathname === "/settings" && !key) return <SettingsScreen live={null} />
  if (!key) return <Unlock publicKey={me.publicKey} />
  if (pathname === "/recovery-key") return <SaveKeyAgain />
  if (live) {
    if (pathname === "/settings") return <SettingsScreen live={live} />
    if (pathname === "/words") return <Words settings={live.settings} />
    return <Takes pages={live.takes} privateKey={key.identity.privateKey} />
  }
  if (!error) return <Loading />
  return (
    <main className="inset">
      <Failure error={error} retry={retry} />
    </main>
  )
}

function SignedIn(props: {
  me: Me
  unlocked: Key | null
  update(me: Me, key: Key | null): void
  lost: Visit["lost"]
  startOver(): Promise<void>
  deleted(): void
  pathname: string
}) {
  const { me, unlocked: key, update, lost, startOver, deleted, pathname } = props
  const api = useMemo(() => new Api(location.origin, null, { userId: me.id, lost }), [])
  const [live, setLive] = useState<LiveAccount | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [offering, setOffering] = useState(false)
  const load = async ({ identity }: Key) => {
    setError(null)
    const openTake = (sealed: RecordingSummary) => openRecording(identity.privateKey, me.id, sealed)
    try {
      setLive(await LiveAccount.load(api, { pieces: identity.pieces, openTake }))
    } catch (error) {
      setError(error)
    }
  }
  useEffect(() => void (key && load(key)), [key])
  useEffect(() => live?.listen(), [live])
  useReturn(() => live?.wake())
  const account: Account = {
    api,
    me,
    key,
    live,
    async unlock(key) {
      // A browser that won't keep the key can still use it until the page closes, and asks for it again after that.
      await saveKey(me.id, key.recoveryKey).catch(() => {})
      setOffering(!me.hasPasskey && (await canUsePasskeys()))
      update({ ...me, publicKey: toBase64(key.identity.publicKey) }, key)
    },
    async refresh() {
      const latest = await api.me()
      update(latest, key)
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
    async deleteAccount() {
      await api.deleteAccount()
      await deleteKey(me.id).catch(() => {})
      deleted()
    },
  }
  return (
    <AccountContext value={account}>
      <Page
        pathname={pathname}
        error={error}
        retry={() => void load(key!)}
        offer={offering ? { close: () => setOffering(false) } : null}
      />
    </AccountContext>
  )
}

/** Runs when someone comes back to this window, or gets back online. */
function useReturn(returned: () => void) {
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
