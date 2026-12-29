import { expect, test } from "bun:test"
import { createRecoveryKey, identityFromRecoveryKey } from "../src"
import vector from "./pieces.json"

test("should open what the Android app and older versions sealed", async () => {
  const { pieces } = await identityFromRecoveryKey(vector.recoveryKey)
  expect(await pieces.idOf(vector.name)).toBe(vector.id)
  expect(await pieces.open(vector.id, vector.version, vector.sealed)).toBe(vector.text)
})

test("should open a piece only as itself, and hide how long it is", async () => {
  const { pieces } = await identityFromRecoveryKey(await createRecoveryKey())
  const other = (await identityFromRecoveryKey(await createRecoveryKey())).pieces
  const [id, otherId] = [await pieces.idOf("word|anna"), await pieces.idOf("word|bo")]
  expect(id).toMatch(/^[\w-]{22}$/)
  expect(id).not.toBe(otherId)
  expect(id).not.toBe(await other.idOf("word|anna"))

  const sealed = await pieces.seal(id, 1, "Anna")
  expect(await pieces.open(id, 1, sealed)).toBe("Anna")
  const openings = [pieces.open(id, 2, sealed), pieces.open(otherId, 1, sealed), other.open(id, 1, sealed)]
  const results = await Promise.allSettled(openings)
  expect(results.map(({ status }) => status)).toEqual(["rejected", "rejected", "rejected"])
  expect((await pieces.seal(id, 1, "x".repeat(250))).length).toBe(sealed.length)
  const long = "å".repeat(2_000)
  expect(await pieces.open(id, 1, await pieces.seal(id, 1, long))).toBe(long)
})
