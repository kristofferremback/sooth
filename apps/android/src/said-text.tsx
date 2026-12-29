import { lineUp } from "@sooth/client/said"
import { useMemo } from "react"
import { StyleSheet } from "react-native"
import { sizes } from "./look"
import { Words } from "./ui"

/** Lining up takes memory for every pair of words, and a phone runs out before a long take is done. */
const LINED_UP_LENGTH = 9_000

/** What was said, with the words crossed out that were left out of the text. */
export function SaidText({ raw, text, size }: { raw: string; text: string; size: keyof typeof sizes }) {
  const segments = useMemo(() => (raw.length > LINED_UP_LENGTH ? null : lineUp(raw, text)), [raw, text])
  return (
    <Words size={size} voice="said" selectable style={styles.text}>
      {segments
        ?.filter(({ said }) => said)
        .map(({ said, written }, i) =>
          written ? (
            said
          ) : (
            <Words key={i} size={size} voice="said" color="quiet" style={styles.left}>
              {said}
            </Words>
          ),
        ) ?? raw}
    </Words>
  )
}

const styles = StyleSheet.create({
  text: { maxWidth: 580 },
  left: { textDecorationLine: "line-through" },
})
