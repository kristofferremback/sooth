/** Passes on what the microphone hears, 20 ms at a time. */
class Ears extends AudioWorkletProcessor {
  heard = new Float32Array(320)
  filled = 0

  process([[samples]]) {
    for (const sample of samples ?? []) {
      this.heard[this.filled++] = sample
      if (this.filled < this.heard.length) continue
      this.port.postMessage(this.heard)
      this.filled = 0
    }
    return true
  }
}
registerProcessor("ears", Ears)
