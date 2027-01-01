import type { LiveSettings } from "@sooth/client/live-settings"
import type { Gateway } from "@sooth/protocol"
import { useEffect, useState } from "react"
import { forgetGatewayLink, linkedGateway } from "./gateway-link"
import { Link, navigate } from "./router"
import { explain, Screen, useBusy } from "./ui"

/** Where a gateway's link leads. One device connects it for all of them. */
export function Connect({ settings }: { settings: LiveSettings }) {
  const [gateway, setGateway] = useState(linkedGateway)
  // Another link in the same tab doesn't load the page anew.
  useEffect(() => {
    const changed = () => location.hash && setGateway(linkedGateway())
    window.addEventListener("hashchange", changed)
    return () => window.removeEventListener("hashchange", changed)
  }, [])
  // Whatever this said was about the link before.
  return <ConnectTo key={gateway?.secret} gateway={gateway} settings={settings} />
}

function ConnectTo({ gateway, settings }: { gateway: Gateway | null; settings: LiveSettings }) {
  const [before] = useState(settings.getGateway)
  const [connected, setConnected] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, run] = useBusy()
  if (!gateway) {
    return (
      <Screen title="That link isn’t complete">
        <p className="inset">
          Run <b>sooth-gateway link</b> on the computer with your models, and open the whole link that it shows.{" "}
          <Link href="/own-models">How to run your own models</Link>
        </p>
      </Screen>
    )
  }
  const { name, url } = gateway
  if (connected) {
    return (
      <Screen title={`${name} is connected`}>
        <div className="inset">
          <p>
            From now on it hears you and writes for you in the apps on all your devices, wherever they can reach it.
            Update Sooth on each of them first: an older version doesn’t know about {name} and goes on with Sooth’s
            models.
          </p>
          <Link className="primary" href="/app/settings">
            Go to settings
          </Link>
        </div>
      </Screen>
    )
  }
  const connect = () =>
    run(async () => {
      try {
        await settings.connectGateway(gateway)
        forgetGatewayLink()
        setConnected(true)
      } catch (error) {
        setProblem(explain(error))
      }
    })
  const leave = () => {
    forgetGatewayLink()
    navigate("/app", { replace: true })
  }
  return (
    <Screen title="Use your own models?">
      <div className="inset">
        <p className="name">
          <bdi>“{name}”</bdi> at <bdi>{url.replace(/^https?:\/\//, "")}</bdi>
        </p>
        <p>
          It will hear everything you dictate and see what the apps read on your screen, instead of Sooth’s models. Only
          connect a computer that belongs to you or someone you trust.
        </p>
        <p>What you’ve said, your words and your settings stay encrypted in Sooth and on all your devices, as before.</p>
        {url.startsWith("http:") && (
          <p>The way there isn’t encrypted. That is fine inside a network like Tailscale, and nowhere else.</p>
        )}
        {before && before.url !== url && (
          <p>
            It takes the place of <bdi>“{before.name}”</bdi>.
          </p>
        )}
        <div className="tools">
          <button className="primary" disabled={busy} onClick={connect}>
            Connect
          </button>
          <button className="tool" disabled={busy} onClick={leave}>
            Not now
          </button>
        </div>
        <p className="problem" role="alert">
          {problem}
        </p>
      </div>
    </Screen>
  )
}
