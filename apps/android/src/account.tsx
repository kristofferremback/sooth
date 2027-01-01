import { Api } from "@sooth/client/api"
import { LiveAccount, type AccountKeys } from "@sooth/client/live-account"
import type { LiveSettings } from "@sooth/client/live-settings"
import type {
  Device,
  Me,
  OpenedRecording,
  RecordingPayload,
  RecordingSummary,
  Settings,
  Snippet,
} from "@sooth/protocol"
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { AppState } from "react-native"
import NativeSooth, { type SoothState } from "./NativeSooth"
import { reach } from "./reach"
import { keepSeen, readSeen } from "./seen"
import { server } from "./server"

export interface Account {
  api: Api
  me: Me
  devices: Device[]
  /** Null without the recovery key. */
  live: LiveAccount | null
}

interface Connection {
  /** Null until the server has answered for the first time. After that the phone keeps what it knows. */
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

const apiWith = (token: string) => new Api(server, token, { lost: () => NativeSooth.refuseToken(token) })

/** The account as the app showed it last. Without that the screens wait for the server, as they do the first time. */
export async function reopenAccount({ signedIn, unlocked }: SoothState): Promise<Account | null> {
  if (!signedIn) return null
  const [token, seen] = await Promise.all([NativeSooth.getToken(), readSeen()])
  if (!token || !seen) return null
  const { me, devices, live } = seen
  if (unlocked && !live) return null
  const api = apiWith(token)
  return { api, me, devices, live: unlocked ? LiveAccount.resume(api, keysOf(me), reach, live!) : null }
}

/** The account as the server has it, and until that has answered as it was. Someone who looks at the app sees it change. */
export function ConnectionProvider(props: { state: SoothState; reopened: Account | null; children: ReactNode }) {
  const { signedIn, unlocked } = props.state
  const [account, setAccount] = useState(props.reopened)
  const [error, setError] = useState<unknown>(null)
  const latest = useRef(account)
  const attempts = useRef(0)

  const connect = async () => {
    const attempt = ++attempts.current
    setError(null)
    try {
      const token = await NativeSooth.getToken()
      if (!token) return
      const known = latest.current?.api.token === token ? latest.current : null
      const api = known?.api ?? apiWith(token)
      const [me, devices] = await Promise.all([api.me(), api.devices()])
      // The same email address may have a new account.
      const before = known?.me.id === me.id && known.me.publicKey === me.publicKey ? known.live : null
      const live = unlocked ? (before ?? (await LiveAccount.load(api, keysOf(me), reach))) : null
      if (attempt !== attempts.current) return
      latest.current = { api, me, devices, live }
      setAccount(latest.current)
    } catch (error) {
      if (attempt === attempts.current) setError(error)
    }
  }
  useEffect(() => {
    if (!signedIn) {
      attempts.current++
      latest.current = null
      return setAccount(null)
    }
    void connect()
    const returns = AppState.addEventListener("change", (state) => state === "active" && void connect())
    return () => returns.remove()
  }, [signedIn, unlocked])

  useEffect(() => (account ? keepSeen(account) : undefined), [account])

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
