import { useEffect, useRef, useState } from "react"
import { AppState, Linking } from "react-native"
import { reopenAccount, type Account } from "./account"
import { Home, type Tab } from "./home"
import NativeSooth, { type RecentText, type SoothState } from "./NativeSooth"
import { missingStep, SetUp } from "./set-up"
import { SigningIn, useSignIn, Welcome } from "./sign-in"
import { InsetsProvider, Step, Title, Words } from "./ui"

const STORAGE_RETRY_MS = 1_000

interface Phone {
  state: SoothState
  recent: RecentText[]
  /** What the first screen is made of, so that nothing in it moves when the server answers. */
  reopened: Account | null
}

/** What Kotlin knows. Read again when it says so, and when the app comes back from Android's settings. */
function usePhone() {
  const [phone, setPhone] = useState<Phone | null>(null)
  /** Only for who was signed in when the app started. */
  const reopening = useRef<Promise<Account | null>>(null)
  const latest = useRef(0)
  const [failed, setFailed] = useState(false)
  const refresh = async () => {
    const asked = ++latest.current
    try {
      const [state, recent] = await Promise.all([NativeSooth.getState(), NativeSooth.getRecentTexts()])
      if (!state.signedIn) reopening.current = Promise.resolve(null)
      const reopened = await (reopening.current ??= reopenAccount(state).catch(() => null))
      // Someone may be signed out since.
      if (asked !== latest.current) return
      setPhone({ state, recent, reopened })
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }
  useEffect(() => {
    if (!failed) return
    const timer = setInterval(() => void refresh(), STORAGE_RETRY_MS)
    return () => clearInterval(timer)
  }, [failed])
  useEffect(() => {
    void refresh()
    const changes = NativeSooth.onChange(() => void refresh())
    const returns = AppState.addEventListener("change", (state) => state === "active" && void refresh())
    return () => {
      changes.remove()
      returns.remove()
    }
  }, [])
  return { phone, failed, refresh }
}

export function App() {
  return (
    <InsetsProvider>
      <Shown />
    </InsetsProvider>
  )
}

/** Where the app opens. MainActivity gives it an address when someone comes for its settings. */
function useFirstTab() {
  const [tab, setTab] = useState<Tab | null>(null)
  useEffect(() => {
    void Linking.getInitialURL().then((url) => setTab(url ? "settings" : "takes"))
    const comings = Linking.addEventListener("url", () => setTab("settings"))
    return () => comings.remove()
  }, [])
  return [tab, setTab] as const
}

/** What there is to do before the app can be used, or else the app. */
function Shown() {
  const { phone, failed, refresh } = usePhone()
  const signIn = useSignIn()
  const [firstTab, setFirstTab] = useFirstTab()
  const { kind } = signIn.state
  if (!phone && failed) return <Unreadable />
  if (!phone || !firstTab || kind === "loading") return null
  if (kind === "waiting" || kind === "denied" || kind === "expired") return <SigningIn signIn={signIn} />
  const { state, recent, reopened } = phone
  if (!state.email) return <Welcome signIn={signIn} />
  const step = state.signedIn ? missingStep(state) : null
  if (step) return <SetUp {...{ step, state, refresh }} />
  const addBubble = () => {
    setFirstTab("settings")
    NativeSooth.setBubbleShown(true)
  }
  return <Home {...{ state, recent, reopened, signIn, firstTab, addBubble }} />
}

/** Not the same as being signed out, and usually over in a moment. */
function Unreadable() {
  return (
    <Step>
      <Title>Sooth can’t open what it stored on this phone</Title>
      <Words>It keeps trying. If this doesn’t go away, restart the phone.</Words>
    </Step>
  )
}
