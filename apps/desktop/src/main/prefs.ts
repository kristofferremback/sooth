import * as z from "zod"
import { MODIFIERS, type Prefs, type Shortcut } from "../shared"
import { readFile, writeFile } from "./files"

/** Linux never hears of fn, which most keyboards handle themselves. */
const DEFAULT_SHORTCUT: Shortcut = {
  modifiers: process.platform === "darwin" ? ["fn", "control", "option"] : ["control", "option"],
  key: null,
}

const schema = z.object({
  shortcut: z
    .object({
      modifiers: z.array(z.enum(MODIFIERS)),
      key: z.object({ code: z.int(), name: z.string() }).nullable(),
    })
    .default(DEFAULT_SHORTCUT),
  microphone: z.string().nullable().default(null),
  size: z.enum(["minimal", "small", "full"]).default("small"),
  alwaysShown: z.boolean().default(true),
  readScreen: z.boolean().default(true),
  pasteCopied: z.boolean().default(false),
  learns: z.boolean().default(true),
  place: z.object({ display: z.number(), x: z.number(), y: z.number() }).nullable().default(null),
  toldVersion: z.string().nullable().default(null),
  triedVersion: z.string().nullable().default(null),
})

/** How the app is set up on this computer. The account's settings are elsewhere, as every device shares them. */
export class PrefsFile {
  private prefs: Prefs

  constructor(
    private readonly path: string,
    private readonly changed: () => void,
  ) {
    const parsed = schema.safeParse(JSON.parse(readFile(path)?.toString() ?? "{}"))
    this.prefs = parsed.data ?? schema.parse({})
  }

  get = (): Prefs => this.prefs

  set(patch: Partial<Prefs>): void {
    this.prefs = { ...this.prefs, ...patch }
    writeFile(this.path, JSON.stringify(this.prefs, null, 2))
    this.changed()
  }
}
