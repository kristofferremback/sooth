import type { CleanupLevel } from "@sooth/protocol"

const raw = "so um can we move the meeting to Tuesday no sorry Thursday I need another day for the for the plan"

/** Something said, and what each level of tidying up makes of it. */
export const EXAMPLE: { raw: string; text: Record<CleanupLevel, string> } = {
  raw,
  text: {
    off: raw,
    light: "So, um, can we move the meeting to Tuesday, no, sorry, Thursday? I need another day for the, for the plan.",
    full: "Can we move the meeting to Thursday? I need another day for the plan.",
  },
}
