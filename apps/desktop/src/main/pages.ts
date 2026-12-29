import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { USER_HEADER } from "@sooth/protocol/headers"
import { app, net, protocol, session, type WebContents } from "electron"

/** An origin of its own for the app's pages, so that they work like those of a website. */
export const PAGES = "sooth://app"
/** Those that the window's one page shows. */
const WINDOW_PATHS = ["/", "/words", "/settings", "/usage"]

/** Has to run before the app is ready. */
export function registerScheme(): void {
  const privileges = { standard: true, secure: true, supportFetchAPI: true, stream: true }
  protocol.registerSchemesAsPrivileged([{ scheme: "sooth", privileges }])
}

/** Serves the pages, and passes their requests on to the server with a token that they never see. */
export function servePages(server: string, getToken: () => string | null): void {
  const sockets = server.replace(/^http/, "ws")
  const policy = [
    "default-src 'self'",
    `connect-src 'self' ${sockets}`,
    "media-src 'self' blob:",
    "img-src 'self' data:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ")

  protocol.handle("sooth", async (request) => {
    const { pathname, search } = new URL(request.url)
    if (pathname.startsWith("/api/")) return ask(request, server + pathname + search, getToken())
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

async function ask(request: Request, url: string, token: string | null): Promise<Response> {
  const headers = new Headers({ ...(token && { authorization: `Bearer ${token}` }) })
  for (const name of ["content-type", USER_HEADER]) {
    const value = request.headers.get(name)
    if (value) headers.set(name, value)
  }
  const { method } = request
  const body = method === "GET" ? undefined : await request.arrayBuffer()
  return fetch(url, { method, headers, body }).catch(() => Response.error())
}

/** Only the stone gets the microphone. */
export function guardPages(stone: WebContents): void {
  const { defaultSession } = session
  const allowed = (from: WebContents | null, permission: string) =>
    from === stone ? permission === "media" : permission === "clipboard-sanitized-write"
  defaultSession.setPermissionCheckHandler((from, permission) => allowed(from, permission))
  defaultSession.setPermissionRequestHandler((from, permission, answer) => answer(allowed(from, permission)))
}
