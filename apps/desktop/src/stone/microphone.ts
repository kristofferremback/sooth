const RATE = 16_000
const FRAME_MS = 100
const FRAME = (RATE * FRAME_MS) / 1_000
/** What was just said is still on its way when someone lets go of the keys. */
const TAIL_MS = 120
/** What is quiet and what is loud, in decibels. */
const [QUIET_DB, LOUD_DB] = [-52, -18]

interface Ears {
  /** From 0 to 1. */
  level(level: number): void
  /** 16 kHz mono s16le. */
  audio(pcm: ArrayBuffer): void
  /** With the name of an error when it stopped by itself. */
  ended(error: string | null): void
  silenced(silenced: boolean): void
}

/** Made once and ahead of time: it takes a while, and the first words shouldn't have to wait for it. */
const context = new AudioContext({ sampleRate: RATE, latencyHint: "interactive" })
const isReady = context.audioWorklet.addModule("/stone/worklet.js").then(() => context.suspend())
/** One can start before the end of the one before. */
let recordings = 0

/** Records until `stop`, or until the microphone does. */
export class Recording {
  private stopped = false
  private over = false
  private stream: MediaStream | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private node: AudioWorkletNode | null = null
  private frame = new Int16Array(FRAME)
  private filled = 0

  constructor(private readonly ears: Ears) {
    recordings++
    this.start().catch((error: unknown) => this.end(error instanceof Error ? error.name : "unknown"))
  }

  stop(): void {
    this.stopped = true
    setTimeout(() => this.node && this.end(null), TAIL_MS)
  }

  private async start(): Promise<void> {
    const audio = { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    const running = isReady.then(() => context.resume())
    const [stream] = await Promise.all([navigator.mediaDevices.getUserMedia({ audio }), running])
    this.stream = stream
    const [track] = stream.getAudioTracks()
    track!.addEventListener("ended", () => this.end("ended"))
    track!.addEventListener("mute", () => this.ears.silenced(true))
    track!.addEventListener("unmute", () => this.ears.silenced(false))
    this.source = context.createMediaStreamSource(stream)
    this.node = new AudioWorkletNode(context, "ears", { numberOfOutputs: 0 })
    this.node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => this.hear(data)
    this.source.connect(this.node)
    if (this.stopped) this.stop()
  }

  private hear(samples: Float32Array): void {
    if (this.over) return
    let sum = 0
    for (const sample of samples) {
      sum += sample * sample
      this.frame[this.filled++] = Math.max(-1, Math.min(1, sample)) * 0x7fff
      if (this.filled === FRAME) this.flush()
    }
    const decibels = 10 * Math.log10(sum / samples.length + 1e-10)
    this.ears.level(Math.max(0, Math.min(1, (decibels - QUIET_DB) / (LOUD_DB - QUIET_DB))))
  }

  private flush(): void {
    if (this.filled) this.ears.audio(this.frame.slice(0, this.filled).buffer)
    this.filled = 0
  }

  private end(error: string | null): void {
    if (this.over) return
    this.flush()
    this.over = true
    this.source?.disconnect()
    for (const track of this.stream?.getTracks() ?? []) track.stop()
    if (--recordings === 0) void context.suspend()
    this.ears.level(0)
    this.ears.ended(error)
  }
}
