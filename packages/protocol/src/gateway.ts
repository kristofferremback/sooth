/**
 * Someone's own computer that hears and tidies up for them, in place of the server. It has the same `/api/take`,
 * `/api/tidy-up`, `/api/learn` and `/api/prompts`. What it makes of a take waits there, sealed, at
 * `GET /api/recordings/:id/sealed`, until a device has brought it to the server and deletes it.
 */
export interface Gateway {
  name: string
  /** An origin, such as https://desk.example.com:8443. */
  url: string
  secret: string
  /** The only one to trust there, as base64 of its DER. Null for one that anyone would trust, or for http. */
  certificate: string | null
}

/** What a gateway answers to a device that it knows. */
export interface GatewayAbout {
  /** The models that it uses, as they are called there. */
  speech: string
  text: string
}

const PATH = "/app/connect"

/** What comes after the # never reaches the server. */
export function gatewayLink(server: string, { name, url, secret, certificate }: Gateway): string {
  const fields = { name, url, secret, ...(certificate && { certificate: toUrl(certificate) }) }
  const parts = Object.entries(fields).map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
  return `${server}${PATH}#${parts.join("&")}`
}

/** Without what a link would have to escape. */
const toUrl = (base64: string) => base64.replace(/=+$/, "").replaceAll("+", "-").replaceAll("/", "_")

const ORIGIN = /^https?:\/\/[^\s/?#@]+$/

/** Null for anything else. Takes the whole link, or only what is after the #. */
export function readGatewayLink(link: string): Gateway | null {
  const fields = new Map<string, string>()
  try {
    for (const part of link.trim().split("#").at(-1)!.split("&")) {
      const at = part.indexOf("=")
      fields.set(part.slice(0, at), decodeURIComponent(part.slice(at + 1)))
    }
  } catch {
    return null
  }
  const [name, url, secret] = ["name", "url", "secret"].map((key) => fields.get(key)?.trim() ?? "") as [
    string,
    string,
    string,
  ]
  const certificate = (fields.get("certificate") ?? "").replaceAll("-", "+").replaceAll("_", "/")
  if (!name || name.length > 80 || !ORIGIN.test(url) || !/^[\w-]{32,200}$/.test(secret)) return null
  if (!/^[A-Za-z0-9+/]{0,4000}$/.test(certificate)) return null
  return { name, url, secret, certificate: certificate.padEnd(Math.ceil(certificate.length / 4) * 4, "=") || null }
}

export function toPem(certificate: string): string {
  return `-----BEGIN CERTIFICATE-----\n${certificate.replace(/.{64}/g, "$&\n").trim()}\n-----END CERTIFICATE-----\n`
}
