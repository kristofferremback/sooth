import { Api } from "@sooth/client/api"
import type { DeviceStart } from "@sooth/protocol"
import { withLinkKey } from "@sooth/protocol/link"
import { useEffect, useState } from "react"
import { Platform, StyleSheet, View } from "react-native"
import NativeSooth from "./NativeSooth"
import { explain, isUnreachable, openWeb, server, signOut, sleep } from "./server"
import { Button, Problem, Step, Title, useBack, Words } from "./ui"

type State =
  | { kind: "loading" | "idle" | "starting" | "expired" | "denied" }
  | { kind: "waiting"; request: DeviceStart }

export interface SignIn {
  state: State
  problem: string | null
  start(): Promise<void>
  openPage(): Promise<void>
  /** Back to where it began. */
  cancel(): Promise<void>
  signOut(): Promise<void>
}

const api = new Api(server, null)
type Answer = Awaited<ReturnType<typeof api.pollDevice>>

/** Asks for a code, and waits until someone has allowed it in a browser. Goes on where a killed app left it. */
export function useSignIn(): SignIn {
  const [state, setState] = useState<State>({ kind: "loading" })
  const [problem, setProblem] = useState<string | null>(null)
  const request = state.kind === "waiting" ? state.request : null

  useEffect(() => {
    // One that can't be read is as good as none: they can begin again.
    void NativeSooth.getPendingSignIn()
      .catch(() => null)
      .then((pending) =>
        setState(pending ? { kind: "waiting", request: JSON.parse(pending) as DeviceStart } : { kind: "idle" }),
      )
  }, [])

  useEffect(() => {
    if (!request) return
    let over = false
    const end = async (kind: "expired" | "denied") => {
      await NativeSooth.setPendingSignIn(null)
      setState({ kind })
    }
    const poll = async () => {
      // The server gives the token only once, so it is kept here until the phone has stored it.
      let approved: Answer | null = null
      while (!over) {
        try {
          const answer: Answer = approved ?? (await api.pollDevice(request.deviceCode))
          if (answer.status === "approved") {
            approved = answer
            // Also when this has been cancelled or closed since.
            const { email, token, userId, publicKey, sealedKey } = answer
            await NativeSooth.signIn(email, token, publicKey && sealedKey ? { userId, publicKey, sealedKey } : null)
            return setState({ kind: "idle" })
          }
          if (over) return
          setProblem(null)
          if (answer.status === "denied" || answer.status === "expired") return await end(answer.status)
        } catch (error) {
          if (!over) {
            const offline = "Can’t reach Sooth. Sign-in continues when you’re back online."
            setProblem(isUnreachable(error) ? offline : explain(error))
          }
        }
        await sleep(request.pollMs)
      }
    }
    void poll()
    return () => {
      over = true
    }
  }, [request])

  const openPage = async (url: string) => {
    const failed = await openWeb(url, `Open ${server}/device somewhere else and enter the code there.`)
    if (failed) setProblem(failed)
  }
  return {
    state,
    problem,
    async start() {
      setProblem(null)
      setState({ kind: "starting" })
      try {
        const started = await api.startDevice(phoneName(), "android")
        // A phone that has the key already doesn't make anyone unlock their browser for it.
        const { unlocked } = await NativeSooth.getState()
        const next = unlocked
          ? started
          : { ...started, approveUrl: withLinkKey(started.approveUrl, await NativeSooth.makeLinkKey()) }
        await NativeSooth.setPendingSignIn(JSON.stringify(next))
        setState({ kind: "waiting", request: next })
        await openPage(next.approveUrl)
      } catch (error) {
        setProblem(explain(error))
        setState({ kind: "idle" })
      }
    },
    openPage: async () => {
      if (request) await openPage(request.approveUrl)
    },
    async cancel() {
      await NativeSooth.setPendingSignIn(null)
      setProblem(null)
      setState({ kind: "idle" })
    },
    async signOut() {
      const revoked = await signOut()
      setProblem(revoked ? null : "Signed out on this phone. Also remove it under Settings on the web.")
    },
  }
}

/** As people know their phone: "Google Pixel 9", or "OnePlus 13" where the model has the maker in it. */
function phoneName(): string {
  if (Platform.OS !== "android") return "Phone"
  const { Manufacturer, Model } = Platform.constants
  const name = Model.toLowerCase().startsWith(Manufacturer.toLowerCase()) ? Model : `${Manufacturer} ${Model}`
  return (name[0]!.toUpperCase() + name.slice(1)).slice(0, 80)
}

export function Welcome({ signIn }: { signIn: SignIn }) {
  const starting = signIn.state.kind === "starting"
  return (
    <Step expression={starting ? "chewing" : "rest"}>
      <Title size="welcome">
        <Words size="welcome" voice="said" color="voice">
          Sooth turns the way you talk
        </Words>
        {"\n"}
        <Words size="welcome" voice="written">
          into the way you write
        </Words>
      </Title>
      <Problem>{signIn.problem}</Problem>
      <SignInButton signIn={signIn} />
    </Step>
  )
}

export function SignInButton({ signIn }: { signIn: SignIn }) {
  return (
    <Button primary style={styles.first} disabled={signIn.state.kind === "starting"} onPress={signIn.start}>
      Sign in
    </Button>
  )
}

/** From the code to the answer. */
export function SigningIn({ signIn }: { signIn: SignIn }) {
  const { state, problem, openPage, start, cancel } = signIn
  const waiting = state.kind === "waiting"
  // While it waits, going back leaves the app like anywhere else, and the sign-in goes on.
  useBack(!waiting, () => void cancel())

  if (waiting) {
    const { userCode } = state.request
    return (
      <Step key="waiting" expression="chewing">
        <Title>Allow this phone in your browser</Title>
        <Words>Only press Allow if the page shows this code:</Words>
        <Words size="title" style={styles.code} accessibilityLabel={userCode.split("").join(" ")}>
          {userCode}
        </Words>
        <Words size="small" color="quiet">
          Sooth is by invitation. If the page says you’re not invited, ask whoever runs {hostOf(server)} to invite you.
        </Words>
        <Problem>{problem}</Problem>
        <View style={styles.buttons}>
          <Button primary onPress={openPage}>
            Open the page again
          </Button>
          <Button onPress={cancel}>Cancel</Button>
        </View>
      </Step>
    )
  }
  const denied = state.kind === "denied"
  return (
    <Step key={state.kind}>
      <Title>{denied ? "This phone wasn’t let in" : "The code is too old"}</Title>
      <Words>
        {denied
          ? "Someone pressed Deny in the browser. If that was a mistake, sign in again and press Allow."
          : "A code works for ten minutes, and only once. Sign in again to get a new one."}
      </Words>
      <View style={styles.buttons}>
        <Button primary onPress={start}>
          Sign in again
        </Button>
        <Button onPress={cancel}>Not now</Button>
      </View>
    </Step>
  )
}

const hostOf = (origin: string) => origin.replace(/^https?:\/\//, "")

const styles = StyleSheet.create({
  first: { marginTop: 16 },
  buttons: { flexDirection: "row", flexWrap: "wrap", columnGap: 24, rowGap: 8, marginTop: 24 },
  code: { fontFamily: "monospace", marginTop: 20, marginBottom: 20 },
})
