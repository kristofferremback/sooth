import { useEffect } from "react"
import { WhatDeletingDoes } from "./delete-account"
import { linkedGateway } from "./gateway-link"
import { linkKeyFor } from "./link-key"
import { Link, useLocation } from "./router"
import { Perch } from "./one-stone"
import { SignIn } from "./sign-in"
import { Screen, Title } from "./ui"

export function Welcome({ expired }: { expired: boolean }) {
  const { pathname, search, searchParams } = useLocation()
  const next = pathname + search
  // Before the sign-in loses it.
  useEffect(() => {
    if (pathname === "/connect") linkedGateway()
    else linkKeyFor(searchParams.get("code"))
  }, [])
  if (pathname === "/delete-account") {
    return (
      <Screen title="Delete your Sooth account">
        <p className="inset">Sign in to the account first. Then you can delete it here.</p>
        <SignIn next={next} />
        <WhatDeletingDoes />
      </Screen>
    )
  }
  if (expired) {
    return (
      <Screen title="Your sign-in ended">
        <p className="inset">Sign in again to carry on where you were.</p>
        <SignIn next={next} />
      </Screen>
    )
  }
  if (pathname === "/device") {
    return (
      <Screen title="Sign in to connect your device">
        <p className="inset">You’ll come back here to let it in.</p>
        <SignIn next={next} />
      </Screen>
    )
  }
  if (pathname === "/connect") {
    return (
      <Screen title="Sign in to use your own models">
        <p className="inset">You’ll come back here to connect them.</p>
        <SignIn next={next} />
      </Screen>
    )
  }
  return (
    <main className="hero">
      <Perch />
      <div>
        <Title>Transcription with a cute rock</Title>
        <p className="pitch">You talk and it types.</p>
        <p className="quiet">
          Your recordings and texts are stored encrypted with a key only you have. We can’t access them.{" "}
          <Link href="/transparency">Who can see what</Link>
        </p>
        <p className="quiet">Invite-only for now. Sign in to join the waitlist.</p>
        <SignIn next={next} />
        <p className="links">
          <Link href="/download">Get the app</Link>
          <Link href="/privacy">Privacy policy</Link>
        </p>
      </div>
    </main>
  )
}

export function SignInFailed({ code, message, next }: { code: string; message: string; next: string }) {
  const waiting = code === "on_waitlist"
  return (
    <Screen title={waiting ? "You’re on the waitlist" : "Signing in didn’t work"}>
      <p className="inset">{message}</p>
      {waiting && <p className="inset quiet">Were you invited with another address? Sign in with that one.</p>}
      <SignIn next={next} />
    </Screen>
  )
}
