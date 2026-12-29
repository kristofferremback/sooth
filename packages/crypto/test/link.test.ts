import { expect, test } from "bun:test"
import { createLinkKey, createRecoveryKey, sealForLink } from "../src"

test("should give the recovery key to whoever made the link only", async () => {
  const [linkKey, other, recoveryKey] = await Promise.all([createLinkKey(), createLinkKey(), createRecoveryKey()])
  const sealed = await sealForLink(linkKey.publicKey, recoveryKey)
  expect(await linkKey.open(sealed)).toBe(recoveryKey)
  expect(await other.open(sealed).catch(() => "refused")).toBe("refused")
})
