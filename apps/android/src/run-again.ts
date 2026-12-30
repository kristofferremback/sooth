import { NOTHING_NEW, type Run, type Runs, type WriteAgain } from "@sooth/client/runs"
import type { OpenedRecording, TakeResult } from "@sooth/protocol"
import { useSyncExternalStore } from "react"
import { never } from "./account"
import NativeSooth from "./NativeSooth"
import { useNotice } from "./notice"
import { explain, isStopped } from "./server"

const NONE: ReadonlyMap<string, Run> = new Map()
const none = () => NONE

const writeAgain: WriteAgain = ({ id, context }, { settings, phrases }, signal) => {
  signal.addEventListener("abort", () => NativeSooth.stopRunningAgain())
  return NativeSooth.runAgain(id, JSON.stringify(context), JSON.stringify(settings), phrases) as Promise<TakeResult>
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
