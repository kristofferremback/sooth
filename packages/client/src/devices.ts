import type { RequestKind } from "@sooth/protocol"
import { DEVICE_KINDS } from "@sooth/protocol/models"
import type { IconName } from "./icons"
import { when } from "./time"

export const DEVICE_ICONS: Record<RequestKind, IconName> = {
  cli: "terminal",
  android: "phone",
  mac: "computer",
  linux: "computer",
  browser: "browser",
}

/** Two can have the same name. */
export function describeDevice(kind: RequestKind, lastUsedAt: number | null): string {
  const name = DEVICE_KINDS[kind]
  return `${name[0]!.toUpperCase()}${name.slice(1)}, ${lastUsedAt ? `last used ${when(lastUsedAt)}` : "not used yet"}`
}
