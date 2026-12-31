import { Api } from "@sooth/client/api"
import { LiveAccount, type AccountKeys } from "@sooth/client/live-account"
import type { LiveSettings } from "@sooth/client/live-settings"
import type { Me, OpenedRecording, RecordingPayload, RecordingSummary, Settings, Snippet } from "@sooth/protocol"
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { AppState } from "react-native"
import NativeSooth, { type SoothState } from "./NativeSooth"
import { reach } from "./reach"
import { server } from "./server"

export interface Account {
  api: Api
  me: Me
  /** Null without the recovery key. */
  live: LiveAccount | null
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

export const useSettings = (live: LiveSettings): Settings => useSyncExternalStore(live.subscribe, live.get)

const NO_SNIPPETS: Snippet[] = []
const noSnippets = () => NO_SNIPPETS
export const never = () => () => {}

/** None without the recovery key. */
export const useSnippets = (live: LiveSettings | undefined): Snippet[] =>
  useSyncExternalStore(live?.subscribe ?? never, live?.getSnippets ?? noSnippets)

/** The key stays in Kotlin. */
const keysOf = ({ id, publicKey }: Me): AccountKeys => ({
  pieces: { idOf: NativeSooth.pieceId, seal: NativeSooth.sealPiece, open: NativeSooth.openPiece },
  openTake: async ({ payload, ...summary }: RecordingSummary) =>
    ({ ...summary, ...JSON.parse(await NativeSooth.openPayload(summary.id, payload)) }) as OpenedRecording,
  sealTo: { userId: id, publicKey: publicKey! },
  sealTake: (id: string, payload: RecordingPayload) => NativeSooth.sealPayload(id, JSON.stringify(payload)),
})

/** The account as the server has it. Someone who looks at the app sees it change. */
export function ConnectionProvider(props: { state: SoothState; children: ReactNode }) {
  const { signedIn, unlocked } = props.state
  const [account, setAccount] = useState<Account | null>(null)
  const [error, setError] = useState<unknown>(null)
  const latest = useRef<Account | null>(null)

  const connect = async () => {
    setError(null)
    try {
      const token = await NativeSooth.getToken()
      if (!token) return
      const known = latest.current?.api.token === token ? latest.current : null
      const api = known?.api ?? new Api(server, token, { lost: () => NativeSooth.refuseToken(token) })
      const me = await api.me()
      const live = unlocked ? (known?.live ?? (await LiveAccount.load(api, keysOf(me), reach))) : null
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
  }, [signedIn, unlocked])

  const live = account?.live
  useEffect(() => {
    if (!live) return
    let stop: (() => void) | null = null
    const look = (state: string) => {
      if (state === "active") return void (stop ??= live.listen())
      stop?.()
      stop = null
    }
    look(AppState.currentState ?? "active")
    const looks = AppState.addEventListener("change", look)
    return () => {
      looks.remove()
      stop?.()
    }
  }, [live])
  return <ConnectionContext value={{ account, error, connect }}>{props.children}</ConnectionContext>
}
