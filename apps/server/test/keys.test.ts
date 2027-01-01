import { expect, test } from "bun:test"
import type { Invite, Passkey } from "@sooth/protocol"
import { newTakeId, speak, TestServer, type TestUser } from "./harness"

const FRIEND = "friend@example.com"

async function dictate(server: TestServer, user: TestUser, takeId = newTakeId()): Promise<string> {
  const take = await server.openTake(user.token, { takeId })
  take.sendAudio(speak(1))
  take.send({ type: "finish", bytes: 3200 })
  await take.waitFor("saved")
  return takeId
}
async function read<T>(server: TestServer, path: string, credentials: string): Promise<T> {
  const res = await server.request("GET", path, credentials)
  expect(res.status).toBe(200)
  return (await res.json()) as T
}

test("should keep nothing personal readable in the database", async () => {
  const server = new TestServer()
  const user = await server.createUser()
  const takeId = await dictate(server, user)
  const passkey = { id: "passkey", name: "Zebra's laptop", lockedKey: Buffer.from("zebra key").toString("base64") }
  expect((await server.request("POST", "/api/passkeys", user.cookie, passkey)).status).toBe(204)
  await server.request("POST", "/api/invites", user.cookie, { email: FRIEND })
  await server.request("POST", "/api/device/start", null, { name: "Zebra's phone", kind: "android" })

  expect(await read<Passkey[]>(server, "/api/passkeys", user.cookie)).toMatchObject([passkey])
  expect(await read<Invite[]>(server, "/api/invites", user.cookie)).toMatchObject([{ email: FRIEND }])
  expect(await read<{ name: string }[]>(server, "/api/devices", user.token)).toMatchObject([{ name: "Laptop" }])

  const { payload } = await read<{ payload: string }>(server, `/api/recordings/${takeId}`, user.token)
  const personal = ["owner@example.com", FRIEND, "Zebra", "zebra", "Laptop", payload, "createdAt", "medium"]
  const stored = await server.stored()
  for (const text of personal) {
    for (const encoding of ["utf8", "base64"] as const)
      expect(stored).not.toContain(Buffer.from(text).toString(encoding))
  }
})
