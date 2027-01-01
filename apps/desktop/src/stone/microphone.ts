import type { Microphones } from "../shared"
import { Voice } from "./voice"

const RATE = 16_000
const FRAME_MS = 100
const FRAME = (RATE * FRAME_MS) / 1_000
/** What was just said is still on its way when someone lets go of the keys. */
const TAIL_MS = 120

interface Ears {
  /** How loud someone talks, from 0 to 1. */
  level(level: number): void
  /** 16 kHz mono s16le. */
  audio(pcm: ArrayBuffer): void
  /** With the name of an error when it stopped by itself. */
  ended(error: string | null): void
  silenced(silenced: boolean): void
  /** Whether the chosen microphone isn't connected. */
  missing(isMissing: boolean): void
}

/** With the system's choice once more, as "default". */
const findInputs = async () =>
  (await navigator.mediaDevices.enumerateDevices()).filter(({ kind, label }) => kind === "audioinput" && label)

export async function findMicrophones(): Promise<Microphones> {
  const inputs = await findInputs()
  const own = inputs.filter(({ deviceId }) => deviceId !== "default")
  const usual = inputs.find(({ deviceId }) => deviceId === "default")
  return {
    names: [...new Set(own.map(({ label }) => label))],
    usual: own.find(({ groupId }) => groupId === usual?.groupId)?.label ?? null,
  }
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
  private readonly voice = new Voice()

  constructor(
    /** Of the microphone. Without one, or while that isn't connected, the system chooses. */
    private readonly name: string | null,
    private readonly ears: Ears,
  ) {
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
    const [stream] = await Promise.all([
      this.choose().then((chosen) => navigator.mediaDevices.getUserMedia({ audio: { ...audio, ...chosen } })),
      running,
    ])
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

  private async choose(): Promise<MediaTrackConstraints> {
    if (this.name === null) return {}
    const chosen = (await findInputs()).find(({ label }) => label === this.name)
    this.ears.missing(!chosen)
    return chosen ? { deviceId: { exact: chosen.deviceId } } : {}
  }

  private hear(samples: Float32Array): void {
    if (this.over) return
    for (const sample of samples) {
      this.frame[this.filled++] = Math.max(-1, Math.min(1, sample)) * 0x7fff
      if (this.filled === FRAME) this.flush()
    }
    this.ears.level(this.voice.level(samples))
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
