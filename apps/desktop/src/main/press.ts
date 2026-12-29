/** Let go sooner than this, it was a tap. */
export const TAP_MS = 300
/** The second tap of a double-tap comes within this. It takes a while to let go of three keys and find them again. */
export const AGAIN_MS = 600
/** Another key this soon means that the shortcut was part of a longer one, for another app. */
const LONGER_MS = 1_000

export interface Talks {
  readonly recording: boolean
  /** False when it can't. */
  start(): boolean
  finish(): void
  cancel(): void
}

/**
 * What holding, tapping and double-tapping the shortcut do. Recording starts with the first press in any case, so that
 * no word is lost while it isn't clear yet which of them it is.
 */
export class Press {
  private state: "up" | "held" | "tapped" = "up"
  /** When that began. */
  private since = 0
  private readonly letGo = new Set<() => void>()

  constructor(private readonly talks: Talks) {}

  /** Resolves when the shortcut isn't held. */
  async released(): Promise<void> {
    if (this.state === "held") await new Promise<void>((resolve) => this.letGo.add(resolve))
  }

  // The times are from the helper, in milliseconds since anything: Sooth may be too busy to hear of a key right away.

  down(at: number): void {
    if (this.state === "tapped") {
      this.state = "up"
      // The take goes on without the keys, until the next press.
      if (at - this.since <= AGAIN_MS) return
      this.talks.cancel()
    }
    if (this.talks.recording) {
      this.state = "up"
      this.talks.finish()
    } else if (this.talks.start()) {
      this.state = "held"
      this.since = at
    }
  }

  up(at: number): void {
    if (this.state !== "held") return
    this.release()
    if (at - this.since >= TAP_MS) {
      this.state = "up"
      return this.talks.finish()
    }
    this.state = "tapped"
    this.since = at
    const over = () => {
      if (this.state !== "tapped" || this.since !== at) return
      this.state = "up"
      this.talks.cancel()
    }
    // After whatever the helper has said by then.
    setTimeout(() => setImmediate(over), AGAIN_MS)
  }

  /** Any other key went down. */
  other(at: number): void {
    if (this.state !== "held" || at - this.since > LONGER_MS) return
    this.state = "up"
    this.release()
    this.talks.cancel()
  }

  private release(): void {
    for (const resolve of this.letGo) resolve()
    this.letGo.clear()
  }
}
