import { fetchAudio, TakeClient, type Api } from "@sooth/client"
import type { WriteAgain } from "@sooth/client/runs"
import { SAMPLE_RATE } from "@sooth/protocol"

/** Someone is looking at it, so after some eight seconds without getting any further it's better to say so. */
const ATTEMPTS = 6

export function writeAgainWith(api: Api, privateKey: CryptoKey, userId: string): WriteAgain {
  return async ({ id, context }, settings, signal) => {
    const opus = await fetchAudio(api, privateKey, userId, id)
    signal.throwIfAborted()
    const pcm = await decode(opus)
    signal.throwIfAborted()
    const take = new TakeClient(
      api,
      { context, settings, save: false },
      { interrupted: (attempt) => attempt >= ATTEMPTS && take.giveUp() },
    )
    signal.addEventListener("abort", () => take.cancel())
    take.push(pcm)
    take.finish()
    return take.result
  }
}

/** To what the server hears: 16 kHz mono s16le. */
async function decode(opus: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const audio = await new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(opus.buffer)
  const samples = audio.getChannelData(0)
  const pcm = new Int16Array(samples.length)
  for (let i = 0; i < samples.length; i++) pcm[i] = Math.max(-1, Math.min(1, samples[i]!)) * 0x7fff
  return new Uint8Array(pcm.buffer)
}
