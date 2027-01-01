import { Api, ApiRequestError, type Visit } from "@sooth/client"
import { accountKeys, unlockAccount } from "@sooth/client/link-device"
import { LiveAccount } from "@sooth/client/live-account"
import { toBase64 } from "@sooth/crypto"
import type { Me } from "@sooth/protocol"
import { useEffect, useMemo, useState, type ReactNode } from "react"
import { AccountContext, SessionContext, useAccount, type Account, type Key } from "./account"
import { AccountDeleted, DeleteAccount } from "./delete-account"
import { Connect } from "./connect"
import { DeviceApproval } from "./device"
import { Frame, PAGES } from "./frame"
import { deleteKey, loadKey, saveKey } from "./keys"
import { hadNav, rememberNav } from "./nav"
import { canUsePasskeys } from "./passkey"
import { MakeKey, OfferPasskey, SaveKeyAgain, Unlock } from "./recovery-key"
import { Link, useLocation } from "./router"
import { SettingsScreen } from "./settings"
import { SITE, SiteFooter, SiteMenu } from "./site"
import { NoTakes, Takes } from "./takes"
import { Failure, LoadingScreen, Screen, useReturn } from "./ui"
import { UsageScreen } from "./usage"
import { SignInFailed, Welcome } from "./welcome"
import { Words } from "./words"

const OTHER_PAGES = ["/app/device", "/app/usage", "/app/delete-account", "/app/recovery-key", "/app/connect"]

type State =
  | { kind: "loading" }
  | { kind: "failed"; error: unknown }
  | { kind: "signedOut"; expired: boolean }
  | { kind: "signedIn"; me: Me; unlocked: Key | null }
  | { kind: "deleted" }

export function App() {
  const { pathname } = useLocation()
  const [state, setState] = useState<State>({ kind: "loading" })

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

  const isUnknown = needsAccount && (state.kind === "loading" || state.kind === "failed") && !signInError
  const inAccount = needsAccount && state.kind === "signedIn"
  const hasNav = isUnknown ? hadNav() : inAccount && state.me.publicKey !== null
  useEffect(() => {
    if (needsAccount && !isUnknown) rememberNav(hasNav)
  }, [needsAccount, isUnknown, hasNav])

  const page = (): ReactNode => {
    if (pathname === "/auth/callback" && signInError) {
      const { code, next } = signInError.dataset
      return <SignInFailed code={code!} message={signInError.content} next={next!} />
    }
    const site = SITE[pathname]
    if (site) return <site.Page />
    if (!needsAccount) {
      return (
        <Screen title="There’s nothing here">
          <p>The address may be mistyped, or the page has moved.</p>
          <Link className="primary" href="/">
            Go to the front page
          </Link>
        </Screen>
      )
    }
    if (state.kind === "loading") return <LoadingScreen alone={!hasNav} />
    if (state.kind === "failed") {
      return (
        <main className="paper">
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

  return (
    <Frame pathname={pathname} hasNav={hasNav} menu={!inAccount && <SiteMenu pathname={pathname} />}>
      {page()}
      {!needsAccount && <SiteFooter />}
    </Frame>
  )
}

async function storedKey(me: Me): Promise<Key | null> {
  const recoveryKey = await loadKey(me.id)
  const identity = recoveryKey && (await unlockAccount(me.publicKey, recoveryKey))
  return identity ? { recoveryKey, identity } : null
}

function Page(props: { pathname: string; error: unknown; retry: () => void; offer: { close(): void } | null }) {
  const { pathname, error, retry, offer } = props
  const { me, key, live } = useAccount()
  // A device waiting for an answer comes first: its code expires.
  if (pathname === "/app/device") return <DeviceApproval />
  if (pathname === "/app/delete-account") return <DeleteAccount />
  if (!me.publicKey) return <MakeKey />
  if (offer) return <OfferPasskey close={offer.close} />
  // Without the words when those can't be had.
  if (pathname === "/app/usage" && (live || !key || error)) return <UsageScreen live={live} />
  if (pathname === "/app/settings" && !key) return <SettingsScreen live={null} />
  if (!key) return <Unlock publicKey={me.publicKey} />
  if (pathname === "/app/recovery-key") return <SaveKeyAgain />
  if (live) {
    if (pathname === "/app/connect") return <Connect settings={live.settings} />
    if (pathname === "/app/settings") return <SettingsScreen live={live} />
    if (pathname === "/app/words") return <Words settings={live.settings} />
    return <Takes live={live} privateKey={key.identity.privateKey} empty={<NoTakes />} />
  }
  if (!error) return <LoadingScreen />
  return (
    <main className="paper">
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
    try {
      setLive(await LiveAccount.load(api, accountKeys(me.id, identity), null))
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
    <SessionContext value={account}>
      <AccountContext value={account}>
        <Page
          pathname={pathname}
          error={error}
          retry={() => void load(key!)}
          offer={offering ? { close: () => setOffering(false) } : null}
        />
      </AccountContext>
    </SessionContext>
  )
}
