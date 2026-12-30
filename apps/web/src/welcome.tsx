import { useEffect } from "react"
import { WhatDeletingDoes } from "./delete-account"
import { linkKeyFor } from "./link-key"
import { Link, useLocation } from "./router"
import { SaidText } from "./said-text"
import { Screen, StoneFoot } from "./ui"

const EXAMPLE = {
  raw:
    "So um can you rename get user by ID to fetch user no sorry to find user in the Tria backend and then like " +
    "check that the sign in tests still pass",
  text: "Rename getUserById to findUser in the Threa backend, then check that the sign-in tests still pass.",
}

function SignIn({ next, children = "Sign in with Google" }: { next: string; children?: string }) {
  return (
    <a className="primary inset" href={`/login?${new URLSearchParams({ next })}`}>
      {children}
    </a>
  )
}

export function Welcome({ expired }: { expired: boolean }) {
  const { pathname, search, searchParams } = useLocation()
  const next = pathname + search
  // Before the sign-in loses it.
  useEffect(() => void linkKeyFor(searchParams.get("code")), [])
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
  return (
    <Screen
      title="Sooth turns the way you talk into the way you write"
      beside
      stone={
        <>
          <div className="texts">
            <SaidText {...EXAMPLE} />
            <p className="text written">{EXAMPLE.text}</p>
          </div>
          <StoneFoot />
        </>
      }
    >
      <div className="inset welcome">
        <p className="quiet">
          Your recordings are locked. Only your own key opens them.{" "}
          <Link href="/transparency">See who can see what</Link>
        </p>
        <SignIn next={next} />
        <p className="quiet">
          <Link href="/download">Get the app</Link>
          <Link href="/privacy">Privacy policy</Link>
        </p>
      </div>
    </Screen>
  )
}

export function SignInFailed({ code, message, next }: { code: string; message: string; next: string }) {
  const refused = code === "not_invited"
  return (
    <Screen title={refused ? "You’re not invited yet" : "Signing in didn’t work"}>
      <p className="inset">{message}</p>
      <SignIn next={next}>{refused ? "Use another account" : "Try again"}</SignIn>
    </Screen>
  )
}
