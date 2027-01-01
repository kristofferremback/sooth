import { Api, ApiRequestError } from "@sooth/client/api"
import { explainOwn } from "@sooth/client/gateway"
import { WHY_NOT_AGAIN } from "@sooth/client/runs"
import { EXAMPLES_MAX } from "@sooth/protocol/models"
import { Linking } from "react-native"
import NativeSooth from "./NativeSooth"

export const { server, commit, version } = NativeSooth.getConstants()

export const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/** Also the code of what SoothModule.kt rejects with. */
const codeOf = (error: unknown) => (error as { code?: string } | null)?.code

export const isUnreachable = (error: unknown) => codeOf(error) === "unreachable"
/** Someone stopped it, so there is nothing to say. */
export const isStopped = (error: unknown) => codeOf(error) === "stopped"

/** What went wrong and what to do. */
export function explain(error: unknown): string {
  const own = explainOwn(error)
  if (own) return own
  switch (codeOf(error)) {
    case "unreachable":
      return "Can’t reach Sooth. Check your connection and try again."
    case "damaged":
      return "This recording can’t be opened. It may be damaged."
    case "not_found":
      return "This recording is no longer there. It was deleted somewhere else."
    case "too_many_examples":
      return `There’s room for ${EXAMPLES_MAX} pins. Unpin one first.`
    default:
      return WHY_NOT_AGAIN[codeOf(error) ?? ""] ?? "Something went wrong. Try again in a moment."
  }
}

/** Signing out doesn't wait any longer than this for a server that may be out of reach. */
const REVOKE_MS = 5_000

/** Signs the phone out, here in any case and on the server if that can be reached. True when it did both. */
export async function signOut(): Promise<boolean> {
  const token = await NativeSooth.getToken()
  const revoked = !token || (await Promise.race([revoke(token), sleep(REVOKE_MS).then(() => false)]))
  await NativeSooth.signOut()
  return revoked
}

async function revoke(token: string): Promise<boolean> {
  try {
    await new Api(server, token).revokeThisDevice()
    return true
  } catch (error) {
    // Then somebody has removed it already.
    return error instanceof ApiRequestError && error.status === 401
  }
}

/** Opens it in the browser. Says what to do when there is none. */
export async function openWeb(url: string, elsewhere = `Open ${url} somewhere else.`): Promise<string | null> {
  try {
    await Linking.openURL(url)
    return null
  } catch {
    return `This phone has no browser. ${elsewhere}`
  }
}
