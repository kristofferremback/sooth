import { useEffect } from "react"
import { WhatDeletingDoes } from "./delete-account"
import { linkedGateway } from "./gateway-link"
import { linkKeyFor } from "./link-key"
import { Link, useLocation } from "./router"
import { Held, MouthPlace } from "./one-stone"
import { SignIn } from "./sign-in"
import { Screen, Title, wear } from "./ui"

const EXAMPLE = "Rename getUserById to findUser, then check that the sign-in tests still pass."
/** What was said besides that. */
const SHED = ["so um", "can you", "fetch user no sorry to", "and like"]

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
      <div>
        <Title>Sooth turns the way you talk into the way you write</Title>
        <p className="quiet">
          Your recordings are locked. Only your own key opens them.{" "}
          <Link href="/transparency">See who can see what</Link>
        </p>
        <SignIn next={next} />
        <p className="links">
          <Link href="/download">Get the app</Link>
          <Link href="/privacy">Privacy policy</Link>
        </p>
      </div>
      <div className="example-stone">
        <Held>
          <p className="written">{EXAMPLE}</p>
          <MouthPlace />
        </Held>
        <p className="shed" aria-hidden="true">
          {SHED.map((words) => (
            <del key={words} className="said" style={{ borderRadius: wear(words, 17) }}>
              {words}
            </del>
          ))}
        </p>
      </div>
    </main>
  )
}

export function SignInFailed({ code, message, next }: { code: string; message: string; next: string }) {
  const refused = code === "not_invited"
  return (
    <Screen title={refused ? "You’re not invited yet" : "Signing in didn’t work"}>
      <p className="inset">{message}</p>
      <SignIn next={next} />
    </Screen>
  )
}
