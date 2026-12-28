const STONE = "M7 66C7 32 24 8 50 8s43 24 43 58c0 22-16 32-43 32S7 88 7 66Z"
const MOUTHS = {
  rest: "M27 62Q50 76 73 62",
  talk: "M22 62q7-15 14 0t14 0 14 0 14 0",
  loud: "M20 62q7.5-34 15 0t15 0 15 0 15 0",
  written: "M31 62l13 13 26-29",
}

export type Expression = keyof typeof MOUTHS | "talking"

/** The stone. `talking` moves its mouth, for as long as something is on its way. */
export function Mark({ expression = "rest", size = 36 }: { expression?: Expression; size?: number }) {
  const mouths = expression === "talking" ? (["rest", "talk", "loud"] as const) : [expression]
  return (
    <svg className={`mark ${expression}`} width={size} height={size * 1.08} viewBox="4 2 92 100" aria-hidden="true">
      <path className="stone" d={STONE} />
      {mouths.map((mouth) => (
        <path key={mouth} className={`mouth ${mouth}`} d={MOUTHS[mouth]} />
      ))}
    </svg>
  )
}
