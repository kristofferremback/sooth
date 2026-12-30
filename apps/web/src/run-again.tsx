import { describeNew, NOTHING_NEW, type Run, type Runs } from "@sooth/client/runs"
import type { OpenedRecording } from "@sooth/protocol"
import { useSyncExternalStore } from "react"
import { useSession } from "./account"
import { Stone } from "./stone"
import { explain, useBusy, useNotice } from "./ui"
import { writeAgainWith } from "./write-again"

const WHY_NOT_READ: Record<string, string | undefined> = {
  OpenError: "This recording can’t be opened. It may be damaged.",
  // Not every browser knows the format.
  EncodingError: "This recording can’t be read here. Try another device.",
}

/** The takes that are being transcribed again, and what someone can do about it. */
export function useRuns(live: Runs, privateKey: CryptoKey) {
  const { api, me } = useSession()
  const say = useNotice()
  return {
    runs: useSyncExternalStore(live.subscribe, live.getState),
    async start(take: OpenedRecording) {
      try {
        const outcome = await live.start(take, writeAgainWith(api, privateKey, me.id))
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

const VERSIONS = [
  { id: "new", name: "New" },
  { id: "old", name: "Old" },
] as const

/** What becomes of a take while it is transcribed again, and then the choice between the two texts. */
export function RunView(props: {
  run: Run
  version: "new" | "old"
  choose: (version: "new" | "old") => void
  stop: () => void
  use: () => Promise<void>
  drop: () => void
}) {
  const { run, version, choose, stop, use, drop } = props
  const [busy, finish] = useBusy()
  const running = run.state === "running"
  return (
    <div className="run">
      <div className="state">
        <Stone expression={running ? "chewing" : "written"} size={36} />
        <p role="status">{running ? "Transcribing again" : describeNew(run.settings)}</p>
        {running && (
          <button className="tool" onClick={stop}>
            Cancel
          </button>
        )}
      </div>
      {!running && (
        <div className="choice">
          <div className="switch" role="group" aria-label="Show">
            {VERSIONS.map(({ id, name }) => (
              <button key={id} aria-pressed={version === id} onClick={() => choose(id)}>
                {name}
              </button>
            ))}
          </div>
          <button className="primary" disabled={busy} onClick={() => void finish(use)}>
            Use the new text
          </button>
          <button className="tool" disabled={busy} onClick={drop}>
            Keep the old one
          </button>
        </div>
      )}
    </div>
  )
}
