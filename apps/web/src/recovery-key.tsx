import { ApiRequestError } from "@sooth/client"
import {
  createRecoveryKey,
  identityFromRecoveryKey,
  InvalidRecoveryKeyError,
  normalizeRecoveryKey,
  toBase64,
} from "@sooth/crypto"
import { useEffect, useState, type ReactNode, type SubmitEvent } from "react"
import { useAccount } from "./app"
import { LinkBrowser } from "./link-browser"
import { createPasskey, isAlreadyThere, isCancelled, openWithPasskey, UnfitPasskeyError } from "./passkey"
import { CopyButton, explain, Failure, Field, Loading, Screen, useBusy, useLoad, useNotice } from "./ui"

/** The account for which another window made a key first, so the one shown here must not be kept. */
let replacedFor: string | null = null

export function MakeKey() {
  const { api, me, unlock, refresh, signOut } = useAccount()
  const { data: key, error, reload } = useLoad(createRecoveryKey)
  const say = useNotice()
  const [saved, setSaved] = useState(false)
  const [typed, setTyped] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, run] = useBusy()

  const save = (event: SubmitEvent) => {
    event.preventDefault()
    if (normalizeRecoveryKey(typed) !== key!.slice(-4)) {
      return setProblem(
        "That doesn’t match the end of the key. Check what you saved, or look at the key again. " +
          "Don’t reload the page: that makes a new key, and the one you saved would open nothing.",
      )
    }
    setProblem(null)
    void run(async () => {
      const identity = await identityFromRecoveryKey(key!)
      const publicKey = toBase64(identity.publicKey)
      try {
        await api.setPublicKey(publicKey).catch(async (error: unknown) => {
          if (!(error instanceof ApiRequestError && error.code === "public_key_set")) throw error
          // It is ours when an earlier answer got lost on the way.
          if ((await api.me()).publicKey !== publicKey) replacedFor = me.id
        })
        if (replacedFor === me.id) await refresh()
        else await unlock({ recoveryKey: key!, identity })
      } catch (error) {
        setProblem(explain(error))
      }
    })
  }

  const account = (
    <p className="quiet apart">
      Signed in as {me.email}.{" "}
      <button
        className="inline"
        onClick={() => signOut().catch((error: unknown) => say({ text: explain(error), failed: true }))}
      >
        Sign out
      </button>
    </p>
  )
  if (saved) {
    return (
      <Screen title="Check that you saved it">
        <div className="inset">
          <form onSubmit={save} noValidate>
            <Field label="Last four characters of your recovery key" problem={problem}>
              {(field) => (
                <input
                  {...field}
                  className="short key"
                  value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                />
              )}
            </Field>
            <div className="tools">
              <button className="primary" disabled={busy}>
                Continue
              </button>
              <button
                type="button"
                className="tool"
                onClick={() => {
                  setSaved(false)
                  setProblem(null)
                }}
              >
                Show the key again
              </button>
            </div>
          </form>
          {account}
        </div>
      </Screen>
    )
  }
  return (
    <Screen title="Save your recovery key">
      <div className="inset">
        <p>
          This key opens your takes, words and settings. Sooth doesn’t have a copy, so if you lose it, nobody can open
          them again.
        </p>
        {error ? <Failure error={error} retry={reload} /> : !key && <Loading>Making your key</Loading>}
        {key && (
          <>
            <p className="key" aria-label="Recovery key">
              {key.split("-").map((group, i) => (
                <span key={i}>{group} </span>
              ))}
            </p>
            <div className="tools">
              <CopyButton text={key} label="Copy key" />
              <DownloadKey text={key} />
            </div>
            <button className="primary" onClick={() => setSaved(true)}>
              I’ve saved it
            </button>
          </>
        )}
        {account}
      </div>
    </Screen>
  )
}

function DownloadKey({ text }: { text: string }) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    // Only the key, so that `sooth login --key-file` can read it.
    const url = URL.createObjectURL(new Blob([`${text}\n`], { type: "text/plain" }))
    setUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [text])
  return (
    <a className="tool" href={url} download="sooth-recovery-key.txt">
      Download
    </a>
  )
}

/** For a link from another device, `gives` says what that gets out of it, and `children` are for who can do without. */
export function Unlock(props: { publicKey: string; gives?: string; children?: ReactNode }) {
  const { publicKey, gives, children } = props
  const { api, me, unlock } = useAccount()
  const passkeys = useLoad(api.passkeys)
  const [linking, setLinking] = useState(false)
  const [typed, setTyped] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const [passkeyProblem, setPasskeyProblem] = useState<string | null>(null)
  const [busy, run] = useBusy()

  /** Rejects with something to say when it isn't this account's. */
  const use = async (recoveryKey: string) => {
    const identity = await identityFromRecoveryKey(recoveryKey)
    if (toBase64(identity.publicKey) !== publicKey) throw new OtherAccountError()
    await unlock({ recoveryKey, identity })
  }

  const open = (event: SubmitEvent) => {
    event.preventDefault()
    void run(async () => {
      try {
        await use(typed)
      } catch (error) {
        if (error instanceof OtherAccountError) {
          setProblem(`That key is for another account. Look for the one you saved for ${me.email}.`)
        } else if (error instanceof InvalidRecoveryKeyError) {
          setProblem("That isn’t a whole recovery key. Check for missing or mistyped characters.")
        } else setProblem(explain(error))
      }
    })
  }
  const openPasskey = () =>
    run(async () => {
      setPasskeyProblem(null)
      try {
        await use(await openWithPasskey(passkeys.data ?? (await api.passkeys())))
      } catch (error) {
        if (!isCancelled(error)) setPasskeyProblem("That passkey can’t unlock Sooth here. Use one of the other ways.")
      }
    })

  return (
    <Screen title="Unlock this browser">
      <div className="inset">
        <p>
          {replacedFor === me.id
            ? "A key was already made for this account in another window or on another device. Use that one. The " +
              "key you were just shown opens nothing, so throw it away."
            : "Your takes, words and settings are locked, and this browser doesn’t have your key yet."}{" "}
          {gives}
        </p>
        {me.hasPasskey && (
          <button className="primary" disabled={busy} onClick={openPasskey}>
            Use your passkey
          </button>
        )}
        <p className="problem" role="alert">
          {passkeyProblem}
        </p>
        {linking ? (
          <LinkBrowser use={use} />
        ) : (
          <button className="tool" onClick={() => setLinking(true)}>
            Use a browser that’s already unlocked
          </button>
        )}
        <form onSubmit={open} noValidate>
          <Field label="Recovery key" problem={problem}>
            {(field) => (
              // A text area, because browsers may remember what was typed in an input.
              <textarea
                {...field}
                className="key"
                rows={3}
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return
                  event.preventDefault()
                  event.currentTarget.form!.requestSubmit()
                }}
                autoComplete="off"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
              />
            )}
          </Field>
          <button className={me.hasPasskey ? "tool" : "primary"} disabled={busy}>
            Unlock
          </button>
        </form>
        {children}
      </div>
    </Screen>
  )
}

class OtherAccountError extends Error {}

/** Once after unlocking, for the next browser. */
export function OfferPasskey({ close }: { close: () => void }) {
  const { add, busy, problem } = useAddPasskey(close)
  return (
    <Screen title="Skip the recovery key next time?">
      <div className="inset">
        <p>
          A passkey opens your takes, words and settings in your other browsers with your fingerprint, face or screen
          lock. The server gets a locked copy of your recovery key that only the passkey can open. Keep the key
          itself too, in case you lose the passkey.
        </p>
        <p className="problem" role="alert">
          {problem}
        </p>
        <div className="tools">
          <button className="primary" disabled={busy} onClick={add}>
            Create a passkey
          </button>
          <button className="tool" onClick={close}>
            Not now
          </button>
        </div>
      </div>
    </Screen>
  )
}

export function useAddPasskey(added: () => void) {
  const { api, me, key, refresh } = useAccount()
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, run] = useBusy()
  const add = () =>
    run(async () => {
      setProblem(null)
      try {
        await api.addPasskey(await createPasskey(me, key!.recoveryKey, await api.passkeys()))
        await refresh()
        added()
      } catch (error) {
        if (error instanceof UnfitPasskeyError) {
          setProblem(
            "This passkey can’t lock anything, so it’s of no use here. You can delete it where your passkeys are kept.",
          )
        } else if (isAlreadyThere(error)) setProblem("You already have a passkey for Sooth there.")
        else if (!isCancelled(error)) setProblem(explain(error))
      }
    })
  return { add, busy, problem }
}
