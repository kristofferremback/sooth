import { tellsVoicesApart, type TranscriptionModel } from "@sooth/protocol"
import { languageCodesOf } from "@sooth/protocol/languages"
import type { ProviderKeys } from "../config"
import type { Log } from "../log"
import type { Timing } from "../timing"
import type { Meter } from "../usage"
import { assemblyai } from "./assemblyai"
import { deepgram } from "./deepgram"
import { elevenlabs } from "./elevenlabs"
import { PieceSession } from "./pieces"
import { RealtimeSession, type Provider, type Session, type SessionEvents, type SpokenLanguages } from "./session"
import { removeLeftPieces, soniox } from "./soniox"

export type ProviderName = keyof ProviderKeys
export const PROVIDERS: Record<ProviderName, Provider> = { elevenlabs, deepgram, assemblyai, soniox }

/** `inPieces` when it isn't live. */
const ROUTES: Record<TranscriptionModel, { provider: ProviderName; model: string; inPieces?: true }> = {
  "elevenlabs/scribe-v3": { provider: "elevenlabs", model: "scribe_v3", inPieces: true },
  "elevenlabs/scribe-v3-live": { provider: "elevenlabs", model: "scribe_v3_live" },
  "deepgram/nova-3": { provider: "deepgram", model: "nova-3" },
  "deepgram/nova-3-prerecorded": { provider: "deepgram", model: "nova-3", inPieces: true },
  "assemblyai/stt-3.7-realtime": { provider: "assemblyai", model: "assemblyai-stt-3-7-realtime" },
  "assemblyai/universal-3.6-pro": { provider: "assemblyai", model: "universal-3-6-pro", inPieces: true },
  "soniox/stt-rt-v6": { provider: "soniox", model: "stt-rt-v6" },
  "soniox/stt-async-v6": { provider: "soniox", model: "stt-async-v6", inPieces: true },
}

const HOUR_MS = 60 * 60 * 1000
/** An hour that is heard again is cut up in some 20 seconds, without keeping everyone else waiting. */
const PIECES_MAX_SPEED = 200

/** A model that is ready to use, with its key and terms filled in. */
export interface Upstream {
  maxSpeed: number
  aheadMs?: number
  /** It was asked to, and can. */
  tellsVoicesApart: boolean
  connect(events: SessionEvents): Session
}
export type ProviderOverrides = Partial<Record<ProviderName, Partial<Pick<Provider, "url" | "maxSpeed" | "piecesUrl">>>>
interface UpstreamOptions {
  terms: readonly string[]
  languages: SpokenLanguages
  tellVoicesApart: boolean
  meter: Meter
}
/** Null when there is no key for the model's provider. */
export type FindUpstream = (model: TranscriptionModel, options: UpstreamOptions) => Upstream | null

/** Now and then, until it is cleared. */
export function keepProvidersEmpty(
  keys: ProviderKeys,
  overrides: ProviderOverrides,
  { leftPiecesMs }: Timing,
  log: Log,
): Timer | undefined {
  const { soniox: apiKey } = keys
  if (!apiKey) return
  const url = overrides.soniox?.piecesUrl ?? soniox.piecesUrl
  return setInterval(() => void removeLeftPieces(url, apiKey, log), leftPiecesMs)
}

export function createTranscription(
  keys: ProviderKeys,
  overrides: ProviderOverrides,
  timing: Timing,
  log: Log,
): FindUpstream {
  return (transcriptionModel, { meter, terms, ...wanted }) => {
    const { provider: name, model, inPieces } = ROUTES[transcriptionModel]
    const apiKey = keys[name]
    if (!apiKey) return null
    const { url, maxSpeed, aheadMs, piecesUrl, protocol, pieces } = { ...PROVIDERS[name], ...overrides[name] }
    const tellVoicesApart = wanted.tellVoicesApart && tellsVoicesApart(transcriptionModel)
    const understood = languageCodesOf(transcriptionModel)
    const codes = wanted.languages.codes.filter((code) => understood.has(code))
    const languages = { ...wanted.languages, codes: codes.toSorted((a, b) => Number(a === "en") - Number(b === "en")) }
    const options = { url, apiKey, model, terms, languages, tellVoicesApart }
    const used = (audioMs: number, usdPerHour: number, paidMs = audioMs) =>
      meter({ kind: "speech", model: transcriptionModel, audioMs, costUsd: (paidMs / HOUR_MS) * usdPerHour })
    if (inPieces) {
      const { hear, usdPerHour } = pieces({ ...options, url: piecesUrl, log })
      return {
        maxSpeed: PIECES_MAX_SPEED,
        tellsVoicesApart: false,
        connect: (events) =>
          new PieceSession(name, hear, events, (ms, paidMs) => used(ms, usdPerHour, paidMs), timing, log),
      }
    }
    return {
      maxSpeed,
      aheadMs,
      tellsVoicesApart: tellVoicesApart,
      connect: (events) => new RealtimeSession(name, protocol(options), events, used, timing, log),
    }
  }
}
