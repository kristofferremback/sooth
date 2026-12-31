import type { Models } from "./gateway"
import type { Heard } from "./runs"
import { TakeClient } from "./take"

/** Someone is looking at it, so after some eight seconds without getting any further it's better to say so. */
const ATTEMPTS = 6

export type HearOptions = ConstructorParameters<typeof TakeClient>[1]
/** Has an account's models write a recording out, without saving it anywhere. */
export type Hear = (pcm: Uint8Array, options: HearOptions, signal: AbortSignal) => Promise<Heard>

export const hearWith =
  (models: Models): Hear =>
  async (pcm, options, signal) => {
    const take = new TakeClient(
      models,
      { ...options, save: false },
      { interrupted: (attempt, { code }) => (attempt >= ATTEMPTS || code === "not_linked") && take.giveUp() },
    )
    signal.addEventListener("abort", () => take.cancel())
    take.push(pcm)
    take.finish()
    return { ...(await take.result), own: take.byOwnModels }
  }
