import { lineUp } from "@sooth/client/said"
import { Fragment, useMemo } from "react"

/** What was said, with the words crossed out that were left out of the text. */
export function SaidText({ raw, text }: { raw: string; text: string }) {
  return (
    <p className="text said">
      <span className="unseen">You said: </span>
      <LeftOut from={raw} to={text} />
    </p>
  )
}

/** How a text was, with the words crossed out that aren't in the one that takes its place. */
export function BeforeText({ before, after }: { before: string; after: string | null }) {
  return (
    <p className="text before">
      <span className="unseen">Before: </span>
      {after === null ? before : <LeftOut from={before} to={after} />}
    </p>
  )
}

function LeftOut({ from, to }: { from: string; to: string }) {
  const segments = useMemo(() => lineUp(from, to), [from, to])
  return segments.map(({ said, written }, i) =>
    !said || written ? (
      said
    ) : (
      <Fragment key={i}>
        <del>{said.trimEnd()}</del>
        {said.slice(said.trimEnd().length)}
      </Fragment>
    ),
  )
}
