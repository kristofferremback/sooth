import type { TakeErrorCode } from "@sooth/protocol"

export class TakeError extends Error {
  constructor(
    readonly code: TakeErrorCode | "unauthorized" | "unreachable" | "not_linked" | "cancelled",
    message: string,
    /** The name of their own gateway, when it is about that and not about Sooth. */
    readonly gateway: string | null = null,
  ) {
    super(message)
  }
}
