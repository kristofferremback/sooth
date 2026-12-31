import type { TranscriptionModel } from "@sooth/protocol"
import { TRANSCRIPTION_MODELS, tellsVoicesApart } from "@sooth/protocol/models"

const names = TRANSCRIPTION_MODELS.filter(({ tellsVoicesApart }) => tellsVoicesApart).map(({ name }) => name)

/** What the switch does, or what to choose for it to do anything. */
export const describeOnlyMyVoice = (model: TranscriptionModel): string =>
  tellsVoicesApart(model)
    ? "Leaves out the TV and other people when they’re quieter than you."
    : `Works when ${names.join(" or ")} listens.`
