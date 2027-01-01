import { Api, TakeError } from "@sooth/client"
import { GatewayApi, type Reach } from "@sooth/client/gateway"
import type { Hear } from "@sooth/client/hear"
import { accountKeys, unlockAccount } from "@sooth/client/link-device"
import { LiveAccount } from "@sooth/client/live-account"
import type { Me } from "@sooth/protocol"
import { SessionContext } from "@sooth/web/account"
import { Frame } from "@sooth/web/frame"
import { useLocation } from "@sooth/web/router"
import { Takes } from "@sooth/web/takes"
import { Failure, LoadingScreen, useLoad, useReturn } from "@sooth/web/ui"
import { UsageScreen } from "@sooth/web/usage"
import { Words } from "@sooth/web/words"
import { useEffect, useMemo } from "react"
import { GATEWAY_PATH } from "../shared"
import { sooth, useDesktop } from "./desktop"
import { SettingsOffline, SettingsScreen } from "./settings"
import { NewVersion } from "./new-version"
import { NoTakes, SetUp } from "./set-up"
import { AddKey, SignIn } from "./sign-in"

/** Asks through the app, which adds the token. Only a socket goes to the server itself, and gets it on its way. */
class WindowApi extends Api {
  constructor(
    private readonly sockets: string,
    userId: string,
  ) {
    super(location.origin, null, { userId, lost: () => sooth.lost() })
  }

  override openSocket(path: string): WebSocket {
    return new WebSocket(this.sockets + path)
  }
}

/** The app has the certificate to trust, and adds the secret. */
const reach: Reach = ({ name, secret }) => new GatewayApi({ name, url: location.origin + GATEWAY_PATH, secret })

/** The app does it, as a page can't choose which certificate to trust. */
const hear: Hear = async (pcm, options, signal) => {
  signal.addEventListener("abort", () => sooth.stopHearing())
  const heard = await sooth.hear(pcm, options)
  if ("result" in heard) return heard.result
  const { code, message, gateway } = heard.error
  throw new TakeError(code, message, gateway)
}

export function App() {
  const { pathname } = useLocation()
  const { account } = useDesktop()
  const recoveryKey = account?.recoveryKey
  return (
    <Frame pathname={pathname} hasNav={Boolean(recoveryKey)} update={<NewVersion />}>
      {!account ? (
        <SignIn />
      ) : !recoveryKey ? (
        <AddKey email={account.email} />
      ) : (
        <SignedIn key={account.userId} userId={account.userId} recoveryKey={recoveryKey} pathname={pathname} />
      )}
    </Frame>
  )
}

interface Opened {
  me: Me
  privateKey: CryptoKey
  live: LiveAccount
}

function SignedIn({ userId, recoveryKey, pathname }: { userId: string; recoveryKey: string; pathname: string }) {
  const { server } = useDesktop()
  const api = useMemo(() => new WindowApi(server.replace(/^http/, "ws"), userId), [])
  const { data, error, reload } = useLoad(async (): Promise<Opened> => {
    const me = await api.me()
    const identity = await unlockAccount(me.publicKey, recoveryKey)
    if (!identity) throw new Error("The recovery key is another account's")
    const live = await LiveAccount.load(api, accountKeys(userId, identity), reach)
    return { me, privateKey: identity.privateKey, live }
  })
  useEffect(() => data?.live.listen(), [data])
  useReturn(() => (error ? reload() : data?.live.wake()))

  if (error) {
    const failure = <Failure error={error} retry={reload} />
    if (pathname === "/app/settings") return <SettingsOffline>{failure}</SettingsOffline>
    return <main className="paper">{failure}</main>
  }
  if (!data) return <LoadingScreen />
  const { me, privateKey, live } = data
  return (
    <SessionContext value={{ api, me, hear }}>
      {pathname === "/app/usage" ? (
        <UsageScreen live={live} />
      ) : pathname === "/app/settings" ? (
        <SettingsScreen live={live} />
      ) : pathname === "/app/words" ? (
        <Words settings={live.settings} />
      ) : (
        <>
          <SetUp />
          <Takes live={live} privateKey={privateKey} empty={<NoTakes />} />
        </>
      )}
    </SessionContext>
  )
}
