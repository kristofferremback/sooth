import { lineUp } from "@sooth/client/said"
import { splitWords } from "@sooth/protocol/writing"
import { useMemo } from "react"
import { StyleSheet, Text } from "react-native"
import { useColors } from "./look"
import { alignment, Words } from "./ui"

/** Lining up takes memory for every pair of words, and a phone runs out before a long take is done. */
const LINED_UP_MAX = 1_600

/** What was said, with the words crossed out that were left out of the text. */
export function SaidText({ raw, text }: { raw: string; text: string }) {
  return (
    <Words size="said" voice="said" color="voice" selectable style={[styles.text, alignment(raw)]}>
      <LeftOut from={raw} to={text} />
    </Words>
  )
}

/** How a text was, with the words crossed out that aren't in the one that takes its place. */
export function BeforeText({ before, after }: { before: string; after: string | null }) {
  return (
    <Words size="said" voice="written" color="quiet" selectable style={[styles.text, alignment(before)]}>
      {after === null ? before : <LeftOut from={before} to={after} />}
    </Words>
  )
}

/** Goes in the words around it, in their voice. */
function LeftOut({ from, to }: { from: string; to: string }) {
  const segments = useMemo(() => (splitWords(from).length > LINED_UP_MAX ? null : lineUp(from, to)), [from, to])
  const { struck } = useColors()
  if (!segments) return from
  return segments.map(({ said, written }, i) =>
    !said || written ? (
      said
    ) : (
      <Text key={i} style={[styles.left, { color: struck }]}>
        {said}
      </Text>
    ),
  )
}

const styles = StyleSheet.create({
  text: { marginBottom: 8 },
  left: { textDecorationLine: "line-through" },
})
