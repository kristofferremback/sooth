import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { DIALER, type Dialer } from "@sooth/client"
import type { Gateway } from "@sooth/protocol"
import { USER_HEADER } from "@sooth/protocol/headers"
import { app, net, protocol, session, type WebContents } from "electron"
import { GATEWAY_PATH } from "../shared"
import { dialerFor } from "./gateway"

/** An origin of its own for the app's pages, so that they work like those of a website. */
export const PAGES = "sooth://app"
/** Those that the window's one page shows. */
const WINDOW_PATHS = ["/app", "/app/words", "/app/settings", "/app/usage"]

/** Has to run before the app is ready. */
export function registerScheme(): void {
  const privileges = { standard: true, secure: true, supportFetchAPI: true, stream: true }
  protocol.registerSchemesAsPrivileged([{ scheme: "sooth", privileges }])
}

/**
 * Serves the pages, and passes their requests on to the server, or to someone's own models, with a token that they never
 * see.
 */
export function servePages(
  server: string,
  getToken: () => string | null,
  getGateway: () => Promise<Gateway | null>,
): void {
  const sockets = server.replace(/^http/, "ws")
  const policy = [
    "default-src 'self'",
    `connect-src 'self' ${sockets}`,
    "img-src 'self' data:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ")

  protocol.handle("sooth", async (request) => {
    const { pathname, search } = new URL(request.url)
    if (pathname.startsWith("/api/")) return ask(request, server + pathname + search, getToken())
    if (pathname.startsWith(`${GATEWAY_PATH}/api/`)) {
      const gateway = await getGateway()
      if (!gateway) return Response.error()
      const { url, secret, certificate } = gateway
      return ask(request, url + pathname.slice(GATEWAY_PATH.length) + search, secret, dialerFor(certificate))
    }
    const file = WINDOW_PATHS.includes(pathname) ? "/window/index.html" : pathname
    // A URL can't lead out of the folder: its dots are resolved already.
    const response = await net.fetch(pathToFileURL(join(app.getAppPath(), "pages", file)).href).catch(() => null)
    if (!response) return new Response(null, { status: 404 })
    const headers = new Headers(response.headers)
    headers.set("content-security-policy", policy)
    return new Response(response.body, { headers })
  })

  const { webRequest } = session.defaultSession
  webRequest.onBeforeSendHeaders({ urls: [`${sockets}/*`] }, ({ requestHeaders }, send) => {
    const token = getToken()
    send({ requestHeaders: { ...requestHeaders, ...(token && { Authorization: `Bearer ${token}` }) } })
  })
}

async function ask(request: Request, url: string, token: string | null, dialer: Dialer = DIALER): Promise<Response> {
  const headers = new Headers({ ...(token && { authorization: `Bearer ${token}` }) })
  for (const name of ["content-type", USER_HEADER]) {
    const value = request.headers.get(name)
    if (value) headers.set(name, value)
  }
  const { method } = request
  const body = method === "GET" ? undefined : await request.arrayBuffer()
  try {
    const answer = await dialer.fetch(url, { method, headers, body })
    // Not every dialer gives one of the kind that Electron takes.
    return new Response(answer.body, { status: answer.status, headers: [...answer.headers] })
  } catch {
    return Response.error()
  }
}

/** Only the stone gets the microphone. */
export function guardPages(stone: WebContents): void {
  const { defaultSession } = session
  const allowed = (from: WebContents | null, permission: string) =>
    from === stone ? permission === "media" : permission === "clipboard-sanitized-write"
  defaultSession.setPermissionCheckHandler((from, permission) => allowed(from, permission))
  defaultSession.setPermissionRequestHandler((from, permission, answer) => answer(allowed(from, permission)))
}
