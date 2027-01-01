import { expect, test } from "bun:test"
import { parseConfig } from "../src/config"

const LOCAL = {
  AUTH_DISABLED: "true",
  DATABASE_URL: "postgres://localhost/sooth",
  OPENROUTER_API_KEY: "x",
  DEEPGRAM_API_KEY: "x",
  BLOB_DIR: "/tmp/blobs",
}
const PRODUCTION = {
  BASE_URL: "https://sooth.example/",
  DATABASE_URL: "postgresql://user:hunter2@db.example:5432/sooth",
  SESSION_SECRET: "s".repeat(32),
  WORKOS_API_KEY: "key",
  WORKOS_CLIENT_ID: "id",
  OWNER_EMAILS: "Me@Example.com, you@example.com",
  OPENROUTER_API_KEY: "x",
  SONIOX_API_KEY: "x",
  S3_BUCKET: "b",
  S3_ENDPOINT: "https://s3.example",
  S3_REGION: "auto",
  S3_ACCESS_KEY_ID: "id",
  S3_SECRET_ACCESS_KEY: "secret",
}

test("should accept a local and a production environment", () => {
  expect(parseConfig(LOCAL)).toMatchObject({ baseUrl: "http://localhost:3000", auth: { kind: "disabled" } })
  expect(parseConfig(PRODUCTION)).toMatchObject({
    baseUrl: "https://sooth.example",
    ownerEmails: ["me@example.com", "you@example.com"],
    blobs: { kind: "s3" },
  })
})

test.each([
  ["auth is disabled on https", { ...PRODUCTION, AUTH_DISABLED: "true" }, "AUTH_DISABLED"],
  ["blobs go to a directory on https", { ...PRODUCTION, S3_BUCKET: "", BLOB_DIR: "/x" }, "BLOB_DIR"],
  ["the database isn't a Postgres", { ...PRODUCTION, DATABASE_URL: "mysql://u:hunter2@db" }, "DATABASE_URL"],
  ["an S3 setting is missing", { ...PRODUCTION, S3_REGION: "" }, "S3_REGION"],
  ["no provider has a key", { ...LOCAL, DEEPGRAM_API_KEY: "" }, "DEEPGRAM_API_KEY"],
  ["what may be given away isn't an amount", { ...PRODUCTION, FREE_MONTHLY_USD: "lots" }, "FREE_MONTHLY_USD"],
  ["nobody could sign in", { ...PRODUCTION, WORKOS_CLIENT_ID: "" }, "WORKOS_CLIENT_ID"],
  ["the session secret is short", { ...PRODUCTION, SESSION_SECRET: "hunter2" }, "SESSION_SECRET"],
])("should refuse to start when %s", (_name, env, named) => {
  expect(() => parseConfig(env)).toThrow(named)
  expect(() => parseConfig(env)).not.toThrow("hunter2")
})
