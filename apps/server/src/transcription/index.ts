import { tellsVoicesApart, type TranscriptionModel } from "@sooth/protocol"
import type { ProviderKeys } from "../config"
import type { Log } from "../log"
import type { Timing } from "../timing"
import type { Meter } from "../usage"
import { assemblyai } from "./assemblyai"
import { deepgram } from "./deepgram"
import { elevenlabs } from "./elevenlabs"
import { RealtimeSession, type Provider, type Session, type SessionEvents } from "./session"
import { soniox } from "./soniox"

export type ProviderName = keyof ProviderKeys
export const PROVIDERS: Record<ProviderName, Provider> = { elevenlabs, deepgram, assemblyai, soniox }

const ROUTES: Record<TranscriptionModel, { provider: ProviderName; model: string }> = {
  "elevenlabs/scribe-v3-live": { provider: "elevenlabs", model: "scribe_v3_live" },
  "deepgram/nova-3": { provider: "deepgram", model: "nova-3" },
  "assemblyai/stt-3.7-realtime": { provider: "assemblyai", model: "assemblyai-stt-3-7-realtime" },
  "soniox/stt-rt-v6": { provider: "soniox", model: "stt-rt-v6" },
}

const HOUR_MS = 60 * 60 * 1000

/** A model that is ready to use, with its key and terms filled in. */
export interface Upstream {
  maxSpeed: number
  aheadMs?: number
  /** It was asked to, and can. */
  tellsVoicesApart: boolean
  connect(events: SessionEvents): Session
}
export type ProviderOverrides = Partial<Record<ProviderName, Partial<Pick<Provider, "url" | "maxSpeed">>>>
interface UpstreamOptions {
  terms: readonly string[]
  tellVoicesApart: boolean
  meter: Meter
}
/** Null when there is no key for the model's provider. */
export type FindUpstream = (model: TranscriptionModel, options: UpstreamOptions) => Upstream | null

export function createTranscription(
  keys: ProviderKeys,
  overrides: ProviderOverrides,
  timing: Timing,
  log: Log,
): FindUpstream {
  return (transcriptionModel, { meter, terms, ...wanted }) => {
    const { provider: name, model } = ROUTES[transcriptionModel]
    const apiKey = keys[name]
    if (!apiKey) return null
    const { url, maxSpeed, aheadMs, protocol } = { ...PROVIDERS[name], ...overrides[name] }
    const tellVoicesApart = wanted.tellVoicesApart && tellsVoicesApart(transcriptionModel)
    const options = { url, apiKey, model, terms, tellVoicesApart }
    const used = (audioMs: number, usdPerHour: number) =>
      meter({ kind: "speech", model: transcriptionModel, audioMs, costUsd: (audioMs / HOUR_MS) * usdPerHour })
    return {
      maxSpeed,
      aheadMs,
      tellsVoicesApart: tellVoicesApart,
      connect: (events) => new RealtimeSession(name, protocol(options), events, used, timing, log),
    }
  }
}
