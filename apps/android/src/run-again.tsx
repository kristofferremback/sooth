import { describeNew, NOTHING_NEW, type Run, type Runs, type WriteAgain } from "@sooth/client/runs"
import type { OpenedRecording, TakeResult } from "@sooth/protocol"
import { useState, useSyncExternalStore } from "react"
import { StyleSheet, View } from "react-native"
import { Mark } from "./mark"
import NativeSooth from "./NativeSooth"
import { useNotice } from "./notice"
import { explain, isStopped } from "./server"
import { Button, Switch, Words } from "./ui"

const NONE: ReadonlyMap<string, Run> = new Map()
const none = () => NONE
const never = () => () => {}

const writeAgain: WriteAgain = ({ id, context }, settings, signal) => {
  signal.addEventListener("abort", () => NativeSooth.stopRunningAgain())
  return NativeSooth.runAgain(id, JSON.stringify(context), JSON.stringify(settings)) as Promise<TakeResult>
}

/** The takes that are being transcribed again, and what someone can do about it. */
export function useRuns(live: Runs | undefined) {
  const say = useNotice()
  return {
    runs: useSyncExternalStore(live?.subscribe ?? never, live?.getState ?? none),
    async start(take: OpenedRecording) {
      try {
        const outcome = await live?.start(take, writeAgain)
        if (outcome === "same" || outcome === "nothing") say({ text: NOTHING_NEW[outcome] })
      } catch (error) {
        if (!isStopped(error)) say({ text: explain(error), failed: true })
      }
    },
    stop: () => live?.stop(),
    async keep(take: OpenedRecording, run: Run & { state: "done" }) {
      try {
        await live?.keep(take, run)
      } catch (error) {
        return say({ text: `The new text wasn’t saved. ${explain(error)}`, failed: true })
      }
      // Only a copy, which the next look at the list doesn't need.
      await NativeSooth.changeRecentText(take.id, run.result.text).catch(() => {})
    },
    drop: (id: string) => live?.drop(id),
  }
}

const VERSIONS = [
  { id: "new", name: "New" },
  { id: "old", name: "Old" },
] as const
export type Version = (typeof VERSIONS)[number]["id"]

/** What becomes of a take while it is transcribed again, and then the choice between the two texts. */
export function RunView(props: {
  run: Run
  version: Version
  choose: (version: Version) => void
  stop: () => void
  use: () => Promise<void>
  drop: () => void
}) {
  const { run, version, choose, stop, use, drop } = props
  const [busy, setBusy] = useState(false)
  const running = run.state === "running"
  return (
    <View style={styles.run}>
      <View style={styles.state} accessibilityLiveRegion="polite">
        <Mark size={36} expression={running ? "chewing" : "written"} />
        <Words style={styles.text}>{running ? "Transcribing again" : describeNew(run.settings)}</Words>
        {running && <Button onPress={stop}>Cancel</Button>}
      </View>
      {!running && (
        <>
          <View style={styles.versions}>
            <Switch options={VERSIONS} value={version} onChange={choose} />
          </View>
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
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  run: { gap: 12, marginTop: 12 },
  state: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 48 },
  text: { flex: 1 },
  // Its first option is under the stone, and not under text that it would have to line up with.
  versions: { marginLeft: 12 },
  choices: { flexDirection: "row", flexWrap: "wrap", columnGap: 24, rowGap: 8 },
})
