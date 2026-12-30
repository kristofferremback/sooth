import { StyleSheet } from "react-native"
import Stone from "./StoneNativeComponent"

export type Expression = "rest" | "chewing" | "written"

/** The native view is this much wider than the stone in it. */
const VIEW = 105 / 86

/** The bubble's own stone. It chews for as long as something is on its way, as it does after a take. */
export function Mark({ expression = "rest", size }: { expression?: Expression; size: number }) {
  const width = size * VIEW
  // The stone alone lines up with the text, so the room around it isn't part of the layout.
  const margin = (size - width) / 2
  return (
    <Stone
      expression={expression}
      style={{ width, height: width, margin }}
      importantForAccessibility="no"
    />
  )
}

/** The mark's mouth, for a stone that the app draws itself. */
export function Mouth({ expression = "rest" }: { expression?: Expression }) {
  return <Stone mouthOnly expression={expression} style={styles.mouth} importantForAccessibility="no" />
}

const styles = StyleSheet.create({
  // It is low in the stone, and here in the middle.
  mouth: { width: 84, height: 84, transform: [{ translateY: -10 }] },
})
