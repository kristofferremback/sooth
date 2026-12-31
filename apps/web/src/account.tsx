import type { Api } from "@sooth/client"
import type { Hear } from "@sooth/client/hear"
import type { LiveAccount } from "@sooth/client/live-account"
import type { Identity } from "@sooth/crypto"
import type { Me } from "@sooth/protocol"
import { createContext, useContext } from "react"

/** What the parts need that the desktop app shows too. */
export interface Session {
  api: Api
  me: Me
  /** What hears a recording again, where that isn't the page. */
  hear?: Hear
}
export const SessionContext = createContext<Session | null>(null)
export const useSession = () => useContext(SessionContext)!

export interface Key {
  recoveryKey: string
  identity: Identity
}

export interface Account extends Session {
  /** Null in a browser that was never given it. */
  key: Key | null
  /** Null without the key, and until the server has answered. */
  live: LiveAccount | null
  unlock(key: Key): Promise<void>
  /** Asks the server for the account again. */
  refresh(): Promise<Me>
  signOut(): Promise<void>
  deleteAccount(): Promise<void>
}
export const AccountContext = createContext<Account | null>(null)
export const useAccount = () => useContext(AccountContext)!
