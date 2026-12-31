import { X509Certificate } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { isIP } from "node:net"
import { join } from "node:path"
import type { Home } from "./config"

const KEY = "key.pem"
const CERTIFICATE = "certificate.pem"
const DAYS = 3_650

export interface Certificate {
  key: string
  cert: string
}

/** Null when there is none yet. */
export function readCertificate(home: Home): Certificate | null {
  const [key, cert] = [join(home.dir, KEY), join(home.dir, CERTIFICATE)]
  if (!existsSync(key) || !existsSync(cert)) return null
  return { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") }
}

/** One of its own, that only those who have a link trust. Every link has it, so a new one breaks them all. */
export function createCertificate(home: Home, hostname: string): void {
  const host = hostname.replace(/^\[|\]$/g, "")
  // In a file, because the openssl of macOS doesn't know `-addext`.
  home.write(
    "certificate.cnf",
    `[req]
distinguished_name = name
x509_extensions = extensions
prompt = no
[name]
CN = Sooth gateway
[extensions]
subjectAltName = ${isIP(host) ? "IP" : "DNS"}:${host}
`,
  )
  // Small enough for a QR code.
  home.write(KEY, openssl("ecparam", "-name", "prime256v1", "-genkey", "-noout"))
  const files = ["-key", join(home.dir, KEY), "-config", join(home.dir, "certificate.cnf")]
  home.write(CERTIFICATE, openssl("req", "-x509", "-new", "-sha256", "-days", String(DAYS), ...files))
}

/** As it is in a link. */
export const certificateBase64 = ({ cert }: Certificate) => cert.replace(/-----[^-]+-----|\s/g, "")

export function certifies({ cert }: Certificate, hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "")
  const certificate = new X509Certificate(cert)
  return (isIP(host) ? certificate.checkIP(host) : certificate.checkHost(host)) !== undefined
}

function openssl(...args: string[]): string {
  const { success, stdout, stderr } = Bun.spawnSync(["openssl", ...args])
  if (!success) throw new Error(`openssl couldn't make a certificate: ${stderr.toString().trim()}`)
  return stdout.toString()
}
