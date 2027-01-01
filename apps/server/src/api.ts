import type { BunRequest } from "bun"
import { fromBase64, seal, toBase64 } from "@sooth/crypto"
import {
  correctionSchema,
  deviceAnswerSchema,
  deviceStartSchema,
  diagnosticsSchema,
  newPasskeySchema,
  newPayloadSchema,
  newPieceSchema,
  PIECE_ID,
  TAKE_ID,
  tidyUpSchema,
  type LatestVersion,
  type Me,
} from "@sooth/protocol"
import { unpackRecording } from "@sooth/protocol/sealed-recording"
import { z } from "zod"
import type { Actor, Auth } from "./auth"
import { findLesson, tidyAgain, type CleanupService } from "./cleanup"
import { FULL_PROMPTS } from "./cleanup-prompts"
import {
  answerDeviceRequest,
  findDeviceRequest,
  listDevices,
  pollDeviceRequest,
  revokeDevice,
  startDeviceRequest,
} from "./devices"
import type { Store } from "./db"
import { HttpError, notFound, readBody } from "./http"
import { newId } from "./ids"
import { createInvite, deleteInvite, listInvites } from "./invites"
import type { Log } from "./log"
import { addPasskey, deletePasskey, listPasskeys } from "./passkeys"
import type { Pieces } from "./pieces"
import type { Recordings } from "./recordings"
import type { Timing } from "./timing"
import type { Usage } from "./usage"
import { deleteUser, setPublicKey, type User } from "./users"
import { leaveWaitlist, listWaiting } from "./waitlist"

export type Handler = (req: BunRequest) => Response | Promise<Response>
export type Routes = Record<string, Partial<Record<"GET" | "POST" | "PUT" | "PATCH" | "DELETE", Handler>>>

const PUBLIC_KEY_BYTES = 32
/** For one person. Someone who tries again while the last ones are going has twice the pins. */
const MAX_WORKING = 10
const publicKeyBody = z.object({ publicKey: z.base64() })
const pollBody = z.object({ deviceCode: z.string().min(1) })
const inviteBody = z.object({ email: z.email().toLowerCase() })
const pageQuery = z.object({
  before: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
})

const afterQuery = z.object({ after: z.coerce.number().int().min(0).default(0) })
const periodQuery = z.object({ from: z.coerce.number().int().min(0), to: z.coerce.number().int().min(0) })

const noContent = () => new Response(null, { status: 204 })
const param = (req: BunRequest, name: string) => (req.params as Record<string, string>)[name]!

function readQuery<T>(req: Request, schema: z.ZodType<T>): T {
  const query = schema.safeParse(Object.fromEntries(new URL(req.url).searchParams))
  if (query.success) return query.data
  const names = [...new Set(query.error.issues.map(({ path }) => path.join(".")))]
  throw new HttpError(400, "bad_request", `Invalid ${names.join(" and ")}`)
}

export function createApiRoutes(deps: {
  baseUrl: string
  store: Store
  auth: Auth
  recordings: Recordings
  pieces: Pieces
  usage: Usage
  cleanupService: Omit<CleanupService, "meter" | "allowed">
  latestVersion(): Promise<LatestVersion>
  /** For what takes longer than Bun leaves a request open. */
  keepOpen(req: Request, ms: number): void
  /** A device that was signed out must not hear any more. It is null for a browser. */
  signedOut(userId: string, deviceId: string | null): void
  /** Nothing of a deleted account may go on. */
  deleted(userId: string): void
  timing: Timing
  log: Log
}): Routes {
  const { baseUrl, store, auth, recordings, pieces, usage, timing, log } = deps

  /** How many times each person has a model at work, apart from their takes. */
  const working = new Map<string, number>()
  const withModel = async <T>(user: User, work: (service: CleanupService) => Promise<T>): Promise<T> => {
    const allowed = () => usage.mayTidyUp(user)
    if (!allowed()) throw new HttpError(403, "free_budget_used", "This server has given away all it can this month")
    const going = working.get(user.id) ?? 0
    // What they cost only counts once they are done.
    if (going >= MAX_WORKING) throw new HttpError(429, "too_many_takes", `Only ${MAX_WORKING} can run at once`)
    working.set(user.id, going + 1)
    try {
      return await work({ ...deps.cleanupService, meter: usage.meter(user.id, newId("try")), allowed })
    } finally {
      const left = working.get(user.id)! - 1
      if (left) working.set(user.id, left)
      else working.delete(user.id)
    }
  }
  const signedIn = (handler: (req: BunRequest, actor: Actor) => Response | Promise<Response>): Handler => {
    return (req) => handler(req, auth.requireActor(req))
  }
  /** For what a lost device must not be able to do. */
  const browser = (handler: (req: BunRequest, user: User) => Response | Promise<Response>): Handler => {
    return (req) => handler(req, auth.requireBrowser(req))
  }
  const owner = (handler: (req: BunRequest, user: User) => Response | Promise<Response>): Handler => {
    return browser((req, user) => {
      if (!auth.isOwner(user)) throw new HttpError(403, "owners_only", "Only owners can do that")
      return handler(req, user)
    })
  }

  return {
    "/api/me": {
      GET: signedIn((_req, { user }) => {
        const me: Me = {
          id: user.id,
          email: user.email,
          owner: auth.isOwner(user),
          publicKey: user.publicKey && toBase64(user.publicKey),
          hasPasskey: listPasskeys(store, user.id).length > 0,
          free: usage.allowance(user),
        }
        return Response.json(me)
      }),
      DELETE: browser(async (_req, user) => {
        await auth.deleteAtWorkOs(user)
        deleteUser(store, user)
        deps.deleted(user.id)
        log("account_deleted")
        return auth.signedOut()
      }),
    },
    "/api/me/public-key": {
      PUT: browser(async (req, user) => {
        const publicKey = fromBase64((await readBody(req, publicKeyBody)).publicKey)
        // The key can't be changed later, so one that can't be sealed to must not get in.
        const usable =
          publicKey.length === PUBLIC_KEY_BYTES &&
          (await seal(publicKey, new Uint8Array(1), new Uint8Array()).then(
            () => true,
            () => false,
          ))
        if (!usable) throw new HttpError(400, "bad_request", "Invalid publicKey")
        if (!setPublicKey(store, user.id, publicKey)) {
          throw new HttpError(409, "public_key_set", "This account already has a recovery key")
        }
        return noContent()
      }),
    },
    "/api/latest-version": {
      GET: async () => Response.json(await deps.latestVersion()),
    },
    "/api/sign-in": {
      POST: (req) => auth.enterCode(req),
    },
    "/api/sign-in/code": {
      POST: (req) => auth.sendCode(req),
    },
    "/api/logout": {
      POST: browser((_req, user) => {
        deps.signedOut(user.id, null)
        return auth.signedOut()
      }),
    },
    "/api/pieces": {
      GET: signedIn((req, { user }) => Response.json(pieces.answer(user.id, readQuery(req, afterQuery).after))),
    },
    "/api/pieces/:id": {
      PUT: signedIn(async (req, { user }) => {
        const id = param(req, "id")
        if (!PIECE_ID.test(id)) throw new HttpError(400, "bad_request", "Invalid id")
        pieces.write(user.id, id, await readBody(req, newPieceSchema))
        return noContent()
      }),
    },
    "/api/devices": {
      GET: signedIn((_req, { user, deviceId }) => Response.json(listDevices(store, user.id, deviceId))),
    },
    "/api/devices/:id": {
      DELETE: signedIn((req, { user }) => {
        const id = param(req, "id")
        if (!revokeDevice(store, user.id, id)) throw notFound("Device")
        deps.signedOut(user.id, id)
        return noContent()
      }),
    },
    "/api/diagnostics": {
      POST: signedIn(async (req, { deviceId }) => {
        const { app, phone, events } = await readBody(req, diagnosticsSchema)
        for (const { at, kind, detail } of events) {
          log("device_diagnostic", { deviceId, app, phone, at: new Date(at).toISOString(), kind, detail })
        }
        return noContent()
      }),
    },
    "/api/device/start": {
      POST: async (req) => {
        const device = await readBody(req, deviceStartSchema)
        // Then nobody can send someone a link that asks for their key as if it were one of their own browsers.
        const userId = device.kind === "browser" ? auth.requireBrowser(req).id : null
        return Response.json(startDeviceRequest(store, baseUrl, device, userId, timing.devicePollMs))
      },
    },
    "/api/device/poll": {
      POST: async (req) => Response.json(pollDeviceRequest(store, (await readBody(req, pollBody)).deviceCode)),
    },
    "/api/device/request": {
      GET: browser((req, user) => {
        const request = findDeviceRequest(store, user.id, new URL(req.url).searchParams.get("code") ?? "")
        if (!request) throw notFound("Code")
        return Response.json(request)
      }),
    },
    "/api/device/approve": {
      POST: browser(async (req, user) => {
        if (!answerDeviceRequest(store, user.id, await readBody(req, deviceAnswerSchema))) throw notFound("Code")
        return noContent()
      }),
    },
    "/api/passkeys": {
      GET: browser((_req, user) => Response.json(listPasskeys(store, user.id))),
      POST: browser(async (req, user) => {
        addPasskey(store, user.id, await readBody(req, newPasskeySchema))
        return noContent()
      }),
    },
    "/api/passkeys/:id": {
      DELETE: browser((req, user) => {
        if (!deletePasskey(store, user.id, param(req, "id"))) throw notFound("Passkey")
        return noContent()
      }),
    },
    "/api/invites": {
      GET: owner(() => Response.json(listInvites(store, baseUrl))),
      POST: owner(async (req, user) => {
        const { email } = await readBody(req, inviteBody)
        return Response.json(createInvite(store, baseUrl, user.id, email), { status: 201 })
      }),
    },
    "/api/waitlist": { GET: owner(() => Response.json(listWaiting(store))) },
    "/api/waitlist/:id": {
      DELETE: owner((req) => {
        if (!leaveWaitlist(store, { id: param(req, "id") })) throw notFound("Address")
        return noContent()
      }),
    },
    "/api/invites/:token": {
      DELETE: owner((req) => {
        if (!deleteInvite(store, param(req, "token"))) throw notFound("Invite")
        return noContent()
      }),
    },
    "/api/tidy-up": {
      POST: signedIn(async (req, { user }) => {
        const asked = await readBody(req, tidyUpSchema)
        deps.keepOpen(req, timing.cleanupAgainMs)
        return Response.json(await withModel(user, (service) => tidyAgain(service, asked, timing)))
      }),
    },
    "/api/prompts": {
      GET: signedIn(() => Response.json(FULL_PROMPTS)),
    },
    "/api/learn": {
      POST: signedIn(async (req, { user }) => {
        const correction = await readBody(req, correctionSchema)
        return Response.json(await withModel(user, (service) => findLesson(service, correction, timing.lessonMs)))
      }),
    },
    "/api/usage": {
      GET: signedIn((req, { user }) => {
        const { from, to } = readQuery(req, periodQuery)
        return Response.json(usage.between(from, to, auth.isOwner(user) ? null : user.id))
      }),
    },
    "/api/recordings": {
      GET: signedIn((req, { user }) => {
        const { before, limit } = readQuery(req, pageQuery)
        return Response.json(recordings.list(user.id, before ?? null, limit))
      }),
    },
    "/api/recordings/:id": {
      GET: signedIn((req, { user }) => {
        const recording = recordings.find(user.id, param(req, "id"))
        if (!recording) throw notFound("Recording")
        return Response.json(recording)
      }),
      PUT: signedIn(async (req, { user }) => {
        const id = param(req, "id")
        if (!TAKE_ID.test(id)) throw new HttpError(400, "bad_request", "Invalid id")
        const sealed = unpackRecording(new Uint8Array(await req.arrayBuffer()))
        if (!sealed) throw new HttpError(400, "bad_request", "Invalid request body")
        // Someone who sends it again, because the answer got lost, has it already, or has deleted it since.
        if (recordings.has(user.id, id)) return noContent()
        const takeBack = usage.countOwn(user.id, id, sealed.about.durationMs)
        let added = false
        try {
          added = await recordings.add(user.id, id, sealed)
        } finally {
          if (!added) takeBack()
        }
        return noContent()
      }),
      DELETE: signedIn(async (req, { user }) => {
        const id = param(req, "id")
        if (!recordings.find(user.id, id)) throw notFound("Recording")
        await recordings.remove(user.id, id)
        return noContent()
      }),
    },
    "/api/recordings/:id/payload": {
      PUT: signedIn(async (req, { user }) => {
        const next = await readBody(req, newPayloadSchema)
        if (!recordings.replacePayload(user.id, param(req, "id"), next)) throw notFound("Recording")
        return noContent()
      }),
    },
    "/api/recordings/:id/audio": {
      GET: signedIn(async (req, { user }) => {
        const audio = await recordings.audio(user.id, param(req, "id"))
        if (!audio) throw notFound("Recording")
        return new Response(audio, { headers: { "content-type": "application/octet-stream" } })
      }),
    },
  }
}
