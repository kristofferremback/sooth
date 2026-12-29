import type { FreeAllowance } from "@sooth/protocol"
import { when } from "./time"

const minutes = (ms: number) => Math.round(ms / 60_000)

export function describeAllowance({ usedMs, limitMs, renewsAt }: FreeAllowance): string {
  return usedMs < limitMs
    ? `You’ve used ${minutes(usedMs)} of your ${minutes(limitMs)} free minutes this month.`
    : `You’ve used this month’s free ${minutes(limitMs)} minutes. You get new ones ${when(renewsAt)}.`
}
