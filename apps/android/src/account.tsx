import { Api } from "@sooth/client/api"
import { LiveSettings } from "@sooth/client/live-settings"
import type { Me, Settings } from "@sooth/protocol"
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { AppState } from "react-native"
import NativeSooth from "./NativeSooth"
import { server } from "./server"

export interface Account {
  api: Api
  me: Me
  live: LiveSettings
}

interface Connection {
  /** Null until the server has answered once. */
  account: Account | null
  /** Why it hasn't. */
  error: unknown
  connect(): Promise<void>
}

const ConnectionContext = createContext<Connection>({ account: null, error: null, connect: async () => {} })
export const useConnection = () => useContext(ConnectionContext)

export const useSettings = ({ live }: Account): Settings => useSyncExternalStore(live.subscribe, live.get)

/** The account as the server has it, asked for again whenever someone comes back to the app. */
export function ConnectionProvider({ signedIn, children }: { signedIn: boolean; children: ReactNode }) {
  const [account, setAccount] = useState<Account | null>(null)
  const [error, setError] = useState<unknown>(null)
  const latest = useRef<Account | null>(null)

  const connect = async () => {
    setError(null)
    try {
      const token = await NativeSooth.getToken()
      if (!token) return
      const known = latest.current
      const api =
        known?.api.token === token
          ? known.api
          : new Api(server, token, { lost: () => NativeSooth.refuseToken(token) })
      const asked = api.me()
      if (known?.api === api) await known.live.refresh(asked.then(({ settings }) => settings))
      const me = await asked
      const live = known?.api === api ? known.live : new LiveSettings(api, me.settings)
      latest.current = { api, me, live }
      setAccount(latest.current)
    } catch (error) {
      setError(error)
    }
  }
  useEffect(() => {
    if (!signedIn) {
      latest.current = null
      return setAccount(null)
    }
    void connect()
    const returns = AppState.addEventListener("change", (state) => state === "active" && void connect())
    return () => returns.remove()
  }, [signedIn])
  return <ConnectionContext value={{ account, error, connect }}>{children}</ConnectionContext>
}
