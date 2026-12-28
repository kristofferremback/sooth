import { ApiRequestError } from "@sooth/client"
import type { DeviceRequest } from "@sooth/protocol"
import { useState, type SubmitEvent } from "react"
import { useAccount } from "./app"
import { Mark } from "./mark"
import { Link, navigate, useLocation } from "./router"
import { DEVICE_KINDS } from "./settings"
import { explain, Failure, Field, Loading, Screen, useBusy, useLoad } from "./ui"

export function DeviceApproval() {
  const code = useLocation().searchParams.get("code")
  return code ? <Request key={code} code={code} /> : <EnterCode />
}

function EnterCode({ missing = false }: { missing?: boolean }) {
  const [typed, setTyped] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    const code = typed.trim()
    if (code.replace(/[\s-]/g, "").length !== 8) return setProblem("The code has eight letters and numbers.")
    navigate(`/device?${new URLSearchParams({ code })}`)
  }
  return (
    <Screen title={missing ? "That code doesn’t work" : "Connect a device"}>
      <form className="inset" onSubmit={submit} noValidate>
        {missing && <p>It may be mistyped, used already or too old. Your device can show you a new one.</p>}
        <Field label="Code on your device" problem={problem}>
          {(field) => (
            <input
              {...field}
              className="short key"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              placeholder="ABCD-1234"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
            />
          )}
        </Field>
        <button className="primary">Continue</button>
      </form>
    </Screen>
  )
}

function Request({ code }: { code: string }) {
  const { api, me } = useAccount()
  const [answer, setAnswer] = useState<"allowed" | "denied" | "missing" | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, run] = useBusy()
  const { data: request, error, reload } = useLoad(() => api.deviceRequest(code))

  const isMissing = (error: unknown) => error instanceof ApiRequestError && error.status === 404
  if (answer === "missing" || isMissing(error)) return <EnterCode missing />
  if (error) {
    return (
      <Screen title="Connect a device">
        <div className="inset">
          <Failure error={error} retry={reload} />
        </div>
      </Screen>
    )
  }
  if (!request) return <Loading />
  if (answer) return <Answered request={request} allowed={answer === "allowed"} />

  const respond = (allow: boolean) =>
    run(async () => {
      try {
        await api.answerDevice(code, allow)
        setAnswer(allow ? "allowed" : "denied")
      } catch (error) {
        if (isMissing(error)) setAnswer("missing")
        else setProblem(explain(error))
      }
    })
  return (
    <Screen title={`Let “${request.name}” use Sooth?`}>
      <div className="inset">
        <p>
          It will act as {me.email}. Only allow it if your {DEVICE_KINDS[request.kind]} shows this code:
        </p>
        <p className="key">{request.userCode}</p>
        <div className="tools">
          <button className="primary" disabled={busy} onClick={() => respond(true)}>
            Allow
          </button>
          <button className="tool" disabled={busy} onClick={() => respond(false)}>
            Deny
          </button>
        </div>
        <p className="problem" role="alert">
          {problem}
        </p>
      </div>
    </Screen>
  )
}

function Answered({ request, allowed }: { request: DeviceRequest; allowed: boolean }) {
  const { me } = useAccount()
  if (!allowed) {
    return (
      <Screen title="Not let in">
        <p className="inset">“{request.name}” can’t use your account. You can close this page.</p>
      </Screen>
    )
  }
  return (
    <Screen
      title={`Go back to your ${DEVICE_KINDS[request.kind]}`}
      mark={
        <div className="inset">
          <Mark expression="written" size={88} />
        </div>
      }
    >
      <p className="inset">“{request.name}” is connected.</p>
      {!me.publicKey && (
        <>
          <p className="inset">Before you can record, you need a recovery key.</p>
          <Link className="primary inset" href="/">
            Make your recovery key
          </Link>
        </>
      )}
    </Screen>
  )
}
