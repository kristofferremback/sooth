import { ApiRequestError } from "@sooth/client"
import { sealForLink } from "@sooth/crypto"
import { DEVICE_KINDS, type DeviceRequest } from "@sooth/protocol"
import { useEffect, useState, type SubmitEvent } from "react"
import { useAccount } from "./account"
import { forgetLinkKey, linkKeyFor } from "./link-key"
import { Mark } from "./mark"
import { MakeKey, Unlock } from "./recovery-key"
import { Link, navigate, useLocation } from "./router"
import { explain, Failure, Field, Loading, Screen, useBusy, useLoad } from "./ui"

export function DeviceApproval() {
  const code = useLocation().searchParams.get("code")
  const [answer, setAnswer] = useState<Answer | null>(null)
  if (answer && (!code || code === answer.code)) return <Answered {...answer} />
  return code ? <Request key={code} code={code} answered={setAnswer} /> : <EnterCode />
}

interface Answer {
  code: string
  request: DeviceRequest
  allowed: boolean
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

function Request({ code, answered }: { code: string; answered(answer: Answer): void }) {
  const { api, me, key } = useAccount()
  const [linkKey] = useState(() => linkKeyFor(code))
  const [withoutKey, setWithoutKey] = useState(false)
  const [missing, setMissing] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, run] = useBusy()
  const { data: request, error, reload } = useLoad(() => api.deviceRequest(code))

  const isMissing = (error: unknown) => error instanceof ApiRequestError && error.status === 404
  if (missing || isMissing(error)) return <EnterCode missing />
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
  const isBrowser = request.kind === "browser"
  const place = isBrowser ? "other browser" : DEVICE_KINDS[request.kind]
  // First the key, as this is the one time that the device can get it without anyone typing it there.
  if (linkKey && !key && !withoutKey) {
    if (!me.publicKey) return <MakeKey />
    return (
      <Unlock publicKey={me.publicKey} gives={`Once it does, it can unlock your ${place} too.`}>
        {!isBrowser && (
          <p className="apart">
            <button className="tool" onClick={() => setWithoutKey(true)}>
              Continue without unlocking
            </button>
          </p>
        )}
      </Unlock>
    )
  }
  const handsOver = linkKey !== null && key !== null

  const respond = (allow: boolean) =>
    run(async () => {
      try {
        const sealedKey = allow && handsOver ? await sealForLink(linkKey, key.recoveryKey) : null
        await api.answerDevice({ userCode: code, allow, sealedKey })
        answered({ code, request, allowed: allow })
      } catch (error) {
        if (isMissing(error)) setMissing(true)
        else setProblem(explain(error))
      }
    })
  return (
    <Screen title={isBrowser ? "Unlock another browser?" : "Let a device use Sooth?"}>
      <div className="inset">
        <p className="name">
          It says its name is <bdi>“{request.name}”</bdi>.
        </p>
        <p>
          {!isBrowser && `It will act as ${me.email}. `}
          {handsOver && "It gets your key, so it can open your recordings, words and settings. "}
          {!isBrowser && !handsOver && "It will ask for your recovery key. "}
          Only allow it if your {place} shows this code:
        </p>
        <p className="key">{request.userCode}</p>
        <p className="warning">
          {isBrowser && !handsOver
            ? "The code alone can’t unlock it. Open the link that it shows, or scan its picture."
            : "If you didn’t start this, press Deny."}
        </p>
        <div className="tools">
          {(handsOver || !isBrowser) && (
            <button className="primary" disabled={busy} onClick={() => respond(true)}>
              Allow
            </button>
          )}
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

function Answered({ request, allowed }: Answer) {
  const { me } = useAccount()
  // The code is used up, so reloading the page must not ask about it again.
  useEffect(() => {
    forgetLinkKey()
    navigate("/device", { replace: true })
  }, [])
  if (!allowed) {
    return (
      <Screen title="Not let in">
        <p className="inset">
          <bdi>“{request.name}”</bdi> can’t use your account. You can close this page.
        </p>
      </Screen>
    )
  }
  const isBrowser = request.kind === "browser"
  const place = isBrowser ? "other browser" : DEVICE_KINDS[request.kind]
  return (
    <Screen
      title={request.kind === "android" ? "Go back to the Sooth app" : `Go back to your ${place}`}
      mark={
        <div className="inset">
          <Mark expression="written" size={88} />
        </div>
      }
    >
      <p className="inset">
        <bdi>“{request.name}”</bdi> is {isBrowser ? "unlocked" : "connected"}.
      </p>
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
