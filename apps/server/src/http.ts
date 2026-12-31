import type { ApiError } from "@sooth/protocol"
import type { z } from "zod"

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export const notFound = (what: string) => new HttpError(404, "not_found", `${what} not found`)

export function errorResponse(error: HttpError): Response {
  const body: ApiError = { error: { code: error.code, message: error.message } }
  return Response.json(body, { status: error.status })
}

/** What an hour of talking became, sealed, in any script. */
export const MAX_JSON_BYTES = 5 * 1024 * 1024

export async function readBody<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
  const parsed = schema.safeParse(parseJson(await readText(req)))
  if (parsed.success) return parsed.data
  const fields = parsed.error.issues.map((issue) => issue.path.join(".")).filter(Boolean)
  throw new HttpError(400, "bad_request", fields.length ? `Invalid ${fields.join(", ")}` : "Invalid request body")
}

/** A request doesn't have to say how long it is. */
async function readText(req: Request): Promise<string> {
  const tooLarge = () => new HttpError(413, "too_large", "That is too much")
  if (Number(req.headers.get("content-length")) > MAX_JSON_BYTES) throw tooLarge()
  if (!req.body) return ""
  const chunks: Uint8Array[] = []
  let bytes = 0
  const reader = req.body.getReader()
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    bytes += read.value.length
    if (bytes > MAX_JSON_BYTES) throw tooLarge()
    chunks.push(read.value)
  }
  return Buffer.concat(chunks).toString()
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export function securityHeaders(https: boolean): Record<string, string> {
  const csp = [
    "default-src 'self'",
    "img-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    // The page has the recovery key. Text that got onto it can't become a script either.
    "require-trusted-types-for 'script'",
    "trusted-types 'none'",
  ]
  return {
    "content-security-policy": csp.join("; "),
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
    "cross-origin-opener-policy": "same-origin",
    "permissions-policy": "camera=(), geolocation=(), microphone=()",
    ...(https ? { "strict-transport-security": "max-age=31536000" } : {}),
  }
}
