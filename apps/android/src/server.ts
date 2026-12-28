import { Api, ApiRequestError } from "@sooth/client/api"
import { Linking } from "react-native"
import NativeSooth from "./NativeSooth"

export const { server } = NativeSooth.getConstants()

export const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

export const isUnreachable = (error: unknown) => error instanceof ApiRequestError && error.status === null

/** What went wrong and what to do. */
export function explain(error: unknown): string {
  if (isUnreachable(error)) return "Can’t reach Sooth. Check your connection and try again."
  return "Something went wrong. Try again in a moment."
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
    const api = new Api(server, token)
    const own = (await api.devices()).find(({ current }) => current)
    if (own) await api.revokeDevice(own.id)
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
