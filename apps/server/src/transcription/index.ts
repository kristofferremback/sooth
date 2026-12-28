import type { TranscriptionModel } from "@sooth/protocol"
import type { ProviderKeys } from "../config"
import type { Log } from "../log"
import type { Timing } from "../timing"
import { assemblyai } from "./assemblyai"
import { deepgram } from "./deepgram"
import { elevenlabs } from "./elevenlabs"
import { RealtimeSession, type Provider, type SessionEvents } from "./session"
import { soniox } from "./soniox"

export type ProviderName = keyof ProviderKeys
export const PROVIDERS: Record<ProviderName, Provider> = { elevenlabs, deepgram, assemblyai, soniox }

const ROUTES: Record<TranscriptionModel, { provider: ProviderName; model: string }> = {
  "elevenlabs/scribe-v3-live": { provider: "elevenlabs", model: "scribe_v3_live" },
  "deepgram/nova-3": { provider: "deepgram", model: "nova-3" },
  "assemblyai/stt-3.7-realtime": { provider: "assemblyai", model: "assemblyai-stt-3-7-realtime" },
  "soniox/stt-rt-v6": { provider: "soniox", model: "stt-rt-v6" },
}

/** A model that is ready to use, with its key and terms filled in. */
export interface Upstream {
  maxSpeed: number
  connect(events: SessionEvents): RealtimeSession
}
export type ProviderOverrides = Partial<Record<ProviderName, Partial<Pick<Provider, "url" | "maxSpeed">>>>
/** Null when the server has no key for the model's provider. */
export type FindUpstream = (model: TranscriptionModel, terms: readonly string[]) => Upstream | null

export function createTranscription(
  keys: ProviderKeys,
  overrides: ProviderOverrides,
  timing: Timing,
  log: Log,
): FindUpstream {
  return (transcriptionModel, terms) => {
    const { provider: name, model } = ROUTES[transcriptionModel]
    const apiKey = keys[name]
    if (!apiKey) return null
    const { url, maxSpeed, protocol } = { ...PROVIDERS[name], ...overrides[name] }
    return {
      maxSpeed,
      connect: (events) => new RealtimeSession(name, protocol({ url, apiKey, model, terms }), events, timing, log),
    }
  }
}
