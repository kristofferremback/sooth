import { lineUp } from "@sooth/client/said"
import { Fragment, useMemo } from "react"

/** What was said, with the words crossed out that were left out of the text. */
export function SaidText({ raw, text }: { raw: string; text: string }) {
  const segments = useMemo(() => lineUp(raw, text), [raw, text])
  return (
    <p className="text said">
      <span className="unseen">You said: </span>
      {segments.map(({ said, written }, i) =>
        !said || written ? (
          said
        ) : (
          <Fragment key={i}>
            <del>{said.trimEnd()}</del>{" "}
          </Fragment>
        ),
      )}
    </p>
  )
}
