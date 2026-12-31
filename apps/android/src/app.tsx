import { useEffect, useState } from "react"
import { AppState, Linking } from "react-native"
import { Home, type Tab } from "./home"
import NativeSooth, { type RecentText, type SoothState } from "./NativeSooth"
import { missingStep, SetUp } from "./set-up"
import { SigningIn, useSignIn, Welcome } from "./sign-in"
import { InsetsProvider, Step, Title, Words } from "./ui"

const STORAGE_RETRY_MS = 1_000

/** What Kotlin knows. Read again when it says so, and when the app comes back from Android's settings. */
function usePhone() {
  const [phone, setPhone] = useState<{ state: SoothState; recent: RecentText[] } | null>(null)
  const [failed, setFailed] = useState(false)
  const refresh = async () => {
    try {
      const [state, recent] = await Promise.all([NativeSooth.getState(), NativeSooth.getRecentTexts()])
      setPhone({ state, recent })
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
  return tab
}

/** What there is to do before the app can be used, or else the app. */
function Shown() {
  const { phone, failed, refresh } = usePhone()
  const signIn = useSignIn()
  const firstTab = useFirstTab()
  const { kind } = signIn.state
  if (!phone && failed) return <Unreadable />
  if (!phone || !firstTab || kind === "loading") return null
  if (kind === "waiting" || kind === "denied" || kind === "expired") return <SigningIn signIn={signIn} />
  const { state, recent } = phone
  if (!state.email) return <Welcome signIn={signIn} />
  const step = state.signedIn ? missingStep(state) : null
  if (step) return <SetUp step={step} stuck={state.accessibility === "stuck"} refresh={refresh} />
  return <Home {...{ state, recent, signIn, firstTab }} />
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
