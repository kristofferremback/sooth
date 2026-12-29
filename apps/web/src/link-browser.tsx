import { createLinkKey } from "@sooth/crypto"
import { withLinkKey } from "@sooth/protocol"
import { useEffect, useState } from "react"
import { encode } from "uqr"
import { useAccount } from "./account"
import { browserName } from "./browser-name"
import { CopyButton, explain, Loading } from "./ui"

type State =
  | { kind: "starting" }
  | { kind: "waiting"; url: string; code: string }
  | { kind: "over"; why: string }

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** Shows a link that another browser can give the recovery key through, and waits for it. */
export function LinkBrowser(props: { use(recoveryKey: string): Promise<void> }) {
  const [round, setRound] = useState(0)
  return <Link key={round} {...props} again={() => setRound(round + 1)} />
}

function Link({ use, again }: { use(recoveryKey: string): Promise<void>; again(): void }) {
  const { api } = useAccount()
  const [state, setState] = useState<State>({ kind: "starting" })
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    let left = false
    const wait = async () => {
      const linkKey = await createLinkKey()
      const { deviceCode, userCode, approveUrl, pollMs } = await api.startDevice(browserName(), "browser")
      if (!left) setState({ kind: "waiting", url: withLinkKey(approveUrl, linkKey.publicKey), code: userCode })
      while (!left) {
        await sleep(pollMs)
        const answer = await api.pollDevice(deviceCode).catch((error: unknown) => {
          setProblem(explain(error))
          return null
        })
        if (!answer || left) continue
        setProblem(null)
        if (answer.status === "unlocked") return await use(await linkKey.open(answer.sealedKey))
        if (answer.status === "denied") return setState({ kind: "over", why: "The other browser said no." })
        if (answer.status === "expired") return setState({ kind: "over", why: "The link is too old." })
      }
    }
    wait().catch((error: unknown) => !left && setState({ kind: "over", why: explain(error) }))
    return () => {
      left = true
    }
  }, [])

  if (state.kind === "starting") return <Loading />
  if (state.kind === "over") {
    return (
      <div className="failure" role="alert">
        <p>{state.why}</p>
        <button className="tool" onClick={again}>
          Make a new link
        </button>
      </div>
    )
  }
  return (
    <div className="link">
      <QrCode text={state.url} />
      <div>
        <p>
          Scan this with a phone where Sooth is unlocked in the browser, or open the link in such a browser. Only press
          Allow there if it shows this code:
        </p>
        <p className="key">{state.code}</p>
        <CopyButton text={state.url} label="Copy link" />
        <p className="problem" role="alert">
          {problem}
        </p>
      </div>
    </div>
  )
}

function QrCode({ text }: { text: string }) {
  const { size, data } = encode(text, { border: 3 })
  const path = data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ""))).join("")
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="QR code of the link">
      <path d={path} />
    </svg>
  )
}
