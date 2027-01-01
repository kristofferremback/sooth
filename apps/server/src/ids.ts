import { createHash } from "node:crypto"

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

/** 5 bits of randomness per character, in Crockford base32. */
export function randomCode(length: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) => ALPHABET[byte & 31]).join("")
}

export function newId(prefix: "usr" | "dev" | "inv" | "try" | "wait"): string {
  return `${prefix}_${randomCode(26).toLowerCase()}`
}

export function newSecret(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")
}

export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex")
}
