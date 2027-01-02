import { SAMPLE_RATE } from "@sooth/protocol"

const INITIAL_BYTES = 1024 * 1024

/** The take's audio so far, in memory only. */
export class PcmBuffer {
  private bytes: Uint8Array
  length = 0

  constructor(initialBytes = INITIAL_BYTES) {
    this.bytes = new Uint8Array(initialBytes)
  }

  append(audio: Uint8Array): void {
    const needed = this.length + audio.length
    if (needed > this.bytes.length) {
      const grown = new Uint8Array(Math.max(needed, this.bytes.length * 2))
      grown.set(this.bytes.subarray(0, this.length))
      this.bytes = grown
    }
    this.bytes.set(audio, this.length)
    this.length = needed
  }

  /** Frees the memory. `length` still says how much there was. */
  release(): void {
    this.bytes = new Uint8Array(0)
  }

  view(start = 0, end = this.length): Uint8Array {
    return this.bytes.subarray(start, end)
  }
}

/** The root mean square of its samples. */
export function loudness(pcm: Uint8Array): number {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  let sum = 0
  for (let at = 0; at + 1 < pcm.length; at += 2) sum += view.getInt16(at, true) ** 2
  return Math.sqrt(sum / (pcm.length / 2))
}

export function toWav(pcm: Uint8Array): Blob {
  const header = new DataView(new ArrayBuffer(44))
  const write = (at: number, text: string) => [...text].forEach((c, i) => header.setUint8(at + i, c.charCodeAt(0)))
  write(0, "RIFF")
  header.setUint32(4, 36 + pcm.length, true)
  write(8, "WAVEfmt ")
  header.setUint32(16, 16, true)
  header.setUint16(20, 1, true)
  header.setUint16(22, 1, true)
  header.setUint32(24, SAMPLE_RATE, true)
  header.setUint32(28, SAMPLE_RATE * 2, true)
  header.setUint16(32, 2, true)
  header.setUint16(34, 16, true)
  write(36, "data")
  header.setUint32(40, pcm.length, true)
  return new Blob([header.buffer, pcm as Uint8Array<ArrayBuffer>], { type: "audio/wav" })
}
