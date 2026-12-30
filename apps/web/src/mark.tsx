const STONE = "M7 66C7 32 24 8 50 8s43 24 43 58c0 22-16 32-43 32S7 88 7 66Z"
const MOUTHS = {
  rest: "M27 62Q50 76 73 62",
  written: "M31 62l13 13 26-29",
}

/** The stone when it has nothing to do. `Stone` is for when it does. */
export function Mark({ expression = "rest", size = 36 }: { expression?: keyof typeof MOUTHS; size?: number }) {
  return (
    <svg className="mark" width={size} height={size * 1.08} viewBox="4 2 92 100" aria-hidden="true">
      <path className="stone" d={STONE} />
      <path className="mouth" d={MOUTHS[expression]} />
    </svg>
  )
}
