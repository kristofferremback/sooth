import type { StoneSize, StoneState, StoneView } from "../shared"

const talking = (settled: string): StoneView => {
  const words = {
    settled,
    partial: "Enough words for the line to glide, and to fade at both of its ends",
    tidied: null,
  }
  return { kind: "recording", take: -1, words, problem: null }
}
const SCENES: [StoneView, StoneSize][] = [
  [talking(""), "small"],
  [talking(""), "full"],
  [talking("- Words\n\nWords"), "full"],
  [talking("- Words\n\nWords\n\nWords"), "minimal"],
  [{ kind: "waiting" }, "minimal"],
  [{ kind: "notice", text: "Words", action: "Undo", learned: true }, "small"],
  [{ kind: "rest" }, "small"],
]
/** Longer than changing from one into the next, and than new text fades in: that is drawn in another way too. */
const SCENE_MS = 350

/**
 * The first time that anything is drawn in a new way, a Mac prepares its graphics for that and stands still for up to
 * half a second. So everything is drawn once before anybody waits for it. `isNeeded` is asked before each scene.
 */
export async function rehearse(show: (state: StoneState) => void, first: StoneState, isNeeded: () => boolean) {
  for (const [view, size] of SCENES) {
    if (!isNeeded()) return
    show({ ...first, view, size })
    await new Promise((resolve) => setTimeout(resolve, SCENE_MS))
  }
}
