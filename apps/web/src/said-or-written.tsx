import { useMemo, useState } from "react"
import { lineUp } from "@sooth/client/said"

/** One take in either voice. Words that are in only one of them fold in and out. */
export function SaidOrWritten({ raw, text, said }: { raw: string; text: string; said: boolean }) {
  // Lining up an hour of speech takes a moment, so it waits until someone asks for what was said.
  const [startsSaid] = useState(said)
  const [asked, setAsked] = useState(said)
  if (said && !asked) setAsked(true)
  const segments = useMemo(() => (asked ? lineUp(raw, text) : null), [asked, raw, text])
  return (
    <p className={`text ${said ? "said" : "written"}${asked && !startsSaid ? " morphing" : ""}`}>
      {segments?.map((segment, i) => {
        if (segment.said && segment.written) return <span key={i}>{said ? segment.said : segment.written}</span>
        const shown = said === !!segment.said
        return (
          <span key={i} className={shown ? "fold shown" : "fold"}>
            {segment.said ? <del>{segment.said.trimEnd()}</del> : segment.written}
            {segment.said && " "}
          </span>
        )
      }) ?? text}
    </p>
  )
}
