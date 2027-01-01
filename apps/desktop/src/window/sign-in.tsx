import { Perch } from "@sooth/web/one-stone"
import { Field, Screen, Title, useBusy } from "@sooth/web/ui"
import { useState, type SubmitEvent } from "react"
import { sooth, useDesktop } from "./desktop"

export function SignIn() {
  const { linking, linkProblem } = useDesktop()
  if (linking) {
    return (
      <Screen title="Say yes in your browser">
        <div className="inset">
          <p>Check that it shows the same code as here.</p>
          <p className="code">{linking.code}</p>
          <div className="tools">
            <button className="tool" onClick={() => sooth.openLink()}>
              Open the page again
            </button>
            <button className="tool" onClick={() => sooth.cancelSignIn()}>
              Cancel
            </button>
          </div>
        </div>
      </Screen>
    )
  }
  return (
    <main className="hero">
      <Perch />
      <div>
        <Title>Transcription with a cute rock</Title>
        <p>Sign in with your browser. This computer then gets your words and settings.</p>
        <div className="sign-in">
          <button className="primary" onClick={() => sooth.signIn()}>
            Sign in
          </button>
        </div>
        <p className="problem" role="alert">
          {linkProblem}
        </p>
      </div>
    </main>
  )
}

/** For when the browser that let this computer in was locked itself. */
export function AddKey({ email }: { email: string }) {
  const [typed, setTyped] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, run] = useBusy()
  const unlock = (event: SubmitEvent) => {
    event.preventDefault()
    void run(async () => {
      const right = await sooth.addKey(typed).catch(() => null)
      if (right === null) setProblem("Can’t reach Sooth. Check your connection and try again.")
      else if (!right) setProblem(`That isn’t the recovery key for ${email}. Check for missing or mistyped characters.`)
    })
  }
  return (
    <Screen title="Unlock Sooth on this computer">
      <div className="inset">
        <p>The browser you used didn’t have your recovery key. Paste it here from where you saved it.</p>
        <form onSubmit={unlock} noValidate>
          <Field label="Recovery key" problem={problem}>
            {(field) => (
              <input
                {...field}
                className="key"
                type="password"
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            )}
          </Field>
          <div className="tools">
            <button className="primary" disabled={busy || !typed}>
              Unlock
            </button>
            <button type="button" className="tool" onClick={() => sooth.signOut()}>
              Sign out
            </button>
          </div>
        </form>
      </div>
    </Screen>
  )
}
