import Stone from "./StoneNativeComponent"

export type Expression = "rest" | "talking" | "written"

/** The native view is this much wider than the stone in it. */
const VIEW = 105 / 86

/** The bubble's own stone. `talking` moves its mouth, for as long as something is on its way. */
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
