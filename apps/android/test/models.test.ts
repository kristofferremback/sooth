import { expect, test } from "bun:test"
import { TRANSCRIPTION_MODELS } from "@sooth/protocol/models"

test("should know in Kotlin which models show no words", async () => {
  const path = "../android/app/src/main/kotlin/build/seer/sooth/take/AccountSettings.kt"
  const [, list] = (await Bun.file(new URL(path, import.meta.url)).text()).match(/WORDLESS_MODELS = setOf\(([^)]*)\)/)!
  const ids = [...list!.matchAll(/"([^"]+)"/g)].map(([, id]) => id)
  expect(ids).toEqual(TRANSCRIPTION_MODELS.filter(({ live }) => !live).map(({ id }) => id))
})
