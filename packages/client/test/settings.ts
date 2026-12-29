import type { PieceBox } from "@sooth/crypto"
import { Api } from "../src"
import { LiveSettings } from "../src/live-settings"

/** What another device of the account sees and changes. */
export async function settingsOn(baseUrl: string, token: string, keys: PieceBox): Promise<LiveSettings> {
  return (await LiveSettings.load(new Api(baseUrl, token), keys)).settings
}
