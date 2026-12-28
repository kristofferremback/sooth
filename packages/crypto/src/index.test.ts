import { expect, test } from "bun:test"
import {
  createRecoveryKey,
  fromBase64,
  identityFromRecoveryKey,
  InvalidRecoveryKeyError,
  open,
  recordingAad,
  seal,
  toBase64,
} from "./index"

const text = new TextEncoder().encode("Threa, not Freya")
const aad = recordingAad("usr_1", "take_1", "payload")

test("should open a sealed blob when the recovery key is retyped sloppily", async () => {
  const recoveryKey = await createRecoveryKey()
  const { publicKey } = await identityFromRecoveryKey(recoveryKey)
  const sealed = await seal(fromBase64(toBase64(publicKey)), text, aad)
  const retyped = await identityFromRecoveryKey(recoveryKey.toLowerCase().replaceAll("-", " ").replaceAll("0", "o"))
  expect(await open(retyped.privateKey, sealed, aad)).toEqual(new Uint8Array(text))
})

test("should refuse to open when the key, the place or the bytes are wrong", async () => {
  const mine = await identityFromRecoveryKey(await createRecoveryKey())
  const other = await identityFromRecoveryKey(await createRecoveryKey())
  const sealed = await seal(mine.publicKey, text, aad)
  const tampered = sealed.with(-1, sealed.at(-1)! ^ 1)
  await expect(open(other.privateKey, sealed, aad)).rejects.toThrow()
  await expect(open(mine.privateKey, sealed, recordingAad("usr_1", "take_2", "payload"))).rejects.toThrow()
  await expect(open(mine.privateKey, new Uint8Array(tampered), aad)).rejects.toThrow()
})

test("should reject a recovery key when one character is mistyped or missing", async () => {
  const recoveryKey = await createRecoveryKey()
  const mistyped = (recoveryKey[0] === "A" ? "B" : "A") + recoveryKey.slice(1)
  await expect(identityFromRecoveryKey(mistyped)).rejects.toBeInstanceOf(InvalidRecoveryKeyError)
  await expect(identityFromRecoveryKey(recoveryKey.slice(1))).rejects.toBeInstanceOf(InvalidRecoveryKeyError)
})
