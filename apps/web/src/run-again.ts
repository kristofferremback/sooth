import { hearWith } from "@sooth/client/hear"
import type { LiveAccount } from "@sooth/client/live-account"
import { NOTHING_NEW, type Run } from "@sooth/client/runs"
import type { OpenedRecording } from "@sooth/protocol"
import { useSyncExternalStore } from "react"
import { useSession } from "./account"
import { explain, useNotice } from "./ui"
import { writeAgainWith } from "./write-again"

const WHY_NOT_READ: Record<string, string | undefined> = {
  OpenError: "This recording can’t be opened. It may be damaged.",
  // Not every browser knows the format.
  EncodingError: "This recording can’t be read here. Try another device.",
}

/** The takes that are being transcribed again, and what someone can do about it. */
export function useRuns({ runs: live, models }: LiveAccount, privateKey: CryptoKey) {
  const { api, me, hear = hearWith(models) } = useSession()
  const say = useNotice()
  return {
    runs: useSyncExternalStore(live.subscribe, live.getState),
    async start(take: OpenedRecording) {
      try {
        const outcome = await live.start(take, writeAgainWith(hear, api, privateKey, me.id))
        if (outcome === "same" || outcome === "nothing") say({ text: NOTHING_NEW[outcome] })
      } catch (error) {
        const name = error instanceof Error ? error.name : ""
        say({ text: WHY_NOT_READ[name] ?? explain(error), failed: true })
      }
    },
    stop: () => live.stop(),
    async keep(take: OpenedRecording, run: Run & { state: "done" }) {
      try {
        await live.keep(take, run)
      } catch (error) {
        say({ text: `The new text wasn’t saved. ${explain(error)}`, failed: true })
      }
    },
    drop: (id: string) => live.drop(id),
  }
}
