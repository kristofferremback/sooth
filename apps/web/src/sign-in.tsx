import { Api, ApiRequestError } from "@sooth/client"
import { useEffect, useState, type SubmitEvent } from "react"
import { explain, Field, focusHeading, useBusy, useNotice } from "./ui"

const api = new Api(location.origin, null)
const SENT = "sooth:code-sent"
const CODE_MS = 10 * 60_000

/** The address a code went to. A phone may throw this page away while someone reads their email. */
function lastSent(): string | null {
  const [at, email] = (sessionStorage.getItem(SENT) ?? "").split(" ")
  return email && Date.now() - Number(at) < CODE_MS ? email : null
}

function whyNot(error: unknown): string {
  if (!(error instanceof ApiRequestError)) return explain(error)
  if (error.code === "bad_code") return "That isn’t the code. Check that it’s from the newest email."
  if (error.code === "code_expired") return "That code doesn’t work any more. Send a new one."
  if (error.code === "too_many_codes") return "That was a lot of codes in a short time. Wait a while and try again."
  if (error.code === "email_failed") return "Codes by email don’t work right now. Try again in a while."
  return explain(error)
}

/** The form that had it is gone. */
const takeFocus = (message: HTMLElement | null) => message?.focus()

/** Both ways in. `next` is the path to go to after that. */
export function SignIn({ next }: { next: string }) {
  const [email, setEmail] = useState(lastSent)
  const [waiting, setWaiting] = useState<string | null>(null)
  const say = useNotice()
  const back = () => {
    sessionStorage.removeItem(SENT)
    setEmail(null)
    setWaiting(null)
    focusHeading()
  }
  if (waiting) {
    return (
      <div className="inset sign-in">
        <p tabIndex={-1} ref={takeFocus}>
          You’re on the waitlist. {waiting}
        </p>
        <button className="tool" onClick={back}>
          Use another address
        </button>
      </div>
    )
  }
  if (email) return <EnterCode email={email} next={next} back={back} wait={setWaiting} />
  const sent = (email: string) => {
    sessionStorage.setItem(SENT, `${Date.now()} ${email}`)
    setEmail(email)
    say({ text: `We’ve sent a code to ${email}.`, unseen: true })
  }
  return (
    <div className="inset sign-in">
      <a className="primary" href={`/login?${new URLSearchParams({ next })}`}>
        Sign in with Google
      </a>
      <SendCode sent={sent} />
    </div>
  )
}

function SendCode({ sent }: { sent(email: string): void }) {
  const [email, setEmail] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, run] = useBusy()
  const send = (event: SubmitEvent) => {
    event.preventDefault()
    setProblem(null)
    void run(async () => {
      try {
        await api.sendCode(email.trim())
        sent(email.trim())
      } catch (error) {
        const refused = error instanceof ApiRequestError && error.code === "bad_request"
        setProblem(refused ? "That isn’t an email address. Check it for typos." : whyNot(error))
      }
    })
  }
  return (
    <form className="add" onSubmit={send} noValidate>
      <Field label="Or get a code by email" problem={problem}>
        {(field) => (
          <input
            {...field}
            type="email"
            placeholder="Your email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="email"
          />
        )}
      </Field>
      <button className="tool" disabled={busy}>
        Send code
      </button>
    </form>
  )
}

function EnterCode(props: { email: string; next: string; back(): void; wait(message: string): void }) {
  const { email, next, back, wait } = props
  const [code, setCode] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, run] = useBusy()
  useEffect(() => document.getElementById("six-digit-code")?.focus(), [])
  const enter = (event: SubmitEvent) => {
    event.preventDefault()
    setProblem(null)
    void run(async () => {
      try {
        const digits = code.replaceAll(/\s/g, "")
        if (!/^\d{6}$/.test(digits)) return setProblem("The code is six digits. Check the email again.")
        await api.enterCode(digits)
        sessionStorage.removeItem(SENT)
        location.assign(next)
      } catch (error) {
        if (error instanceof ApiRequestError && error.code === "on_waitlist") {
          sessionStorage.removeItem(SENT)
          return wait(error.message)
        }
        setProblem(whyNot(error))
      }
    })
  }
  return (
    <div className="inset sign-in">
      <p>We’ve sent a code to {email}. If it isn’t there in a minute, look in your spam.</p>
      <form className="add" onSubmit={enter} noValidate>
        <Field label="Six-digit code" problem={problem}>
          {(field) => (
            <input
              {...field}
              inputMode="numeric"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              autoComplete="one-time-code"
            />
          )}
        </Field>
        <button className="primary" disabled={busy}>
          Sign in
        </button>
      </form>
      <button className="tool" onClick={back}>
        Send a new code or use Google
      </button>
    </div>
  )
}
