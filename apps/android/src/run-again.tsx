import type { Take, TakePages } from "@sooth/client/take-pages"
import type { Settings } from "@sooth/protocol"
import { CLEANUP_MODELS, TRANSCRIPTION_MODELS } from "@sooth/protocol/models"
import { useState } from "react"
import { StyleSheet, View } from "react-native"
import type { Account } from "./account"
import { Mark } from "./mark"
import NativeSooth, { type WrittenAgain } from "./NativeSooth"
import { useNotice } from "./notice"
import { explain, isStopped } from "./server"
import { Button, Words } from "./ui"

/** A take that is being written out once more, or was and waits for someone to choose between the two. */
export type Run = { state: "running" } | { state: "done"; result: WrittenAgain; settings: Settings }

/** One at a time: starting another one stops the one before. */
export function useRuns(account: Account | null, pages: TakePages | null) {
  const say = useNotice()
  const [runs, setRuns] = useState<ReadonlyMap<string, Run>>(new Map())
  const set = (id: string, run: Run | null) =>
    setRuns((runs) => {
      const next = new Map(runs)
      if (run) next.set(id, run)
      else next.delete(id)
      return next
    })

  return {
    runs,
    async start({ id, opened }: Take) {
      if (!account || !opened) return
      const settings = account.live.get()
      set(id, { state: "running" })
      try {
        const result = await NativeSooth.runAgain(id, JSON.stringify(opened.context), JSON.stringify(settings))
        const same = result.text === opened.text
        set(id, same ? null : { state: "done", result, settings })
        if (same) say({ text: "It came out the same" })
      } catch (error) {
        set(id, null)
        if (!isStopped(error)) say({ text: explain(error), failed: true })
      }
    },
    drop: (id: string) => set(id, null),
    /** The phone seals it, because the server can't. */
    async keep(take: Take, { result, settings }: Run & { state: "done" }) {
      const { id, opened } = take
      if (!account || !pages || !opened) return
      const { words, transcriptionModel, cleanupModel, cleanupLevel } = settings
      const models = { transcriptionModel, cleanupModel, cleanupLevel }
      const written = { ...result, words, context: opened.context }
      try {
        const payload = await NativeSooth.sealPayload(id, JSON.stringify(written))
        await account.api.replacePayload(id, { payload, ...models })
      } catch (error) {
        return say({ text: `The new text wasn’t saved. ${explain(error)}`, failed: true })
      }
      pages.replace({ ...take, opened: { ...opened, ...models, ...written, cleanup: written.cleanup as typeof opened.cleanup } })
      set(id, null)
      // Only a copy, which the next look at the list doesn't need.
      await NativeSooth.changeRecentText(id, result.text).catch(() => {})
    },
  }
}

export function Running() {
  return (
    <View style={styles.running} accessibilityLiveRegion="polite">
      <Mark size={32} expression="talking" />
      <Words style={styles.text}>Running it again</Words>
      <Button onPress={() => NativeSooth.stopRunningAgain()}>Cancel</Button>
    </View>
  )
}

const nameOf = (models: readonly { id: string; name: string }[], id: string) =>
  models.find((model) => model.id === id)?.name ?? id

export function Choosing({ settings, use, drop }: { settings: Settings; use: () => Promise<void>; drop: () => void }) {
  const [busy, setBusy] = useState(false)
  const speech = nameOf(TRANSCRIPTION_MODELS, settings.transcriptionModel)
  const tidied = settings.cleanupLevel !== "off"
  return (
    <>
      <Words size="small" color="quiet" style={styles.models}>
        {tidied
          ? `The new one is by ${speech} and ${nameOf(CLEANUP_MODELS, settings.cleanupModel)}.`
          : `The new one is by ${speech}, and not tidied up.`}
      </Words>
      <View style={styles.choices}>
        <Button
          primary
          disabled={busy}
          onPress={() => {
            setBusy(true)
            void use().finally(() => setBusy(false))
          }}
        >
          Use the new text
        </Button>
        <Button disabled={busy} onPress={drop}>
          Keep the old one
        </Button>
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  running: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 14, minHeight: 48 },
  text: { flexGrow: 1 },
  models: { marginTop: 8 },
  choices: { flexDirection: "row", flexWrap: "wrap", columnGap: 24, rowGap: 8, marginTop: 12 },
})
