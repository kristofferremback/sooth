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
