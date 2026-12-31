/** Every wait, in one place so tests can shorten them. */
export interface Timing {
  /** How often a take socket says that it is still there. */
  aliveMs: number
  /** The same for a socket that waits for changes, which is open much longer. */
  liveAliveMs: number
  /** Providers end long sessions, so a take moves to a new one after this. */
  rotateMs: number
  /** How long a take waits for more audio, or for its client to come back. */
  idleMs: number
  openTimeoutMs: number
  /** How long to wait for the last words once the provider has all audio. */
  flushWaitMs: number
  /** One entry per attempt to reopen a failed provider session. */
  reopenDelaysMs: readonly number[]
  speculateMs: number
  cleanupLiveMs: number
  cleanupFinalMs: number
  /** For a text that was heard before. All of it starts at once, however long it is. */
  cleanupAgainMs: number
  /** For what someone's own change of a text has to teach. */
  lessonMs: number
  /** One entry per retry after the first attempt. */
  saveRetryDelaysMs: readonly number[]
  /** How long until a copy of a key that couldn't be written or deleted is tried again. */
  keyRetryMs: number
  /** How often it is looked whether the backup has to be tried again. */
  backupLookMs: number
  /** How long a change has to get into the backup. */
  backupCopyMs: number
  shutdownMs: number
  /** How often a device asks whether its sign-in was approved. */
  devicePollMs: number
  /** How long a code that was sent by email can be used. The email says how long that is. */
  emailCodeMs: number
}

export const DEFAULT_TIMING: Timing = {
  aliveMs: 5_000,
  liveAliveMs: 25_000,
  rotateMs: 9 * 60 * 1000,
  idleMs: 2 * 60 * 1000,
  openTimeoutMs: 5_000,
  flushWaitMs: 3_000,
  reopenDelaysMs: [250, 500, 1_000],
  speculateMs: 300,
  cleanupLiveMs: 6_500,
  cleanupFinalMs: 8_000,
  cleanupAgainMs: 110_000,
  lessonMs: 8_000,
  saveRetryDelaysMs: [500, 2_000],
  keyRetryMs: 10_000,
  backupLookMs: 10 * 60 * 1000,
  backupCopyMs: 15_000,
  shutdownMs: 10_000,
  devicePollMs: 2_000,
  emailCodeMs: 10 * 60 * 1000,
}
