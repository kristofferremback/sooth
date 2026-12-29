import { ApiRequestError } from "@sooth/client"
import {
  createRecoveryKey,
  identityFromRecoveryKey,
  InvalidRecoveryKeyError,
  normalizeRecoveryKey,
  toBase64,
} from "@sooth/crypto"
import { useEffect, useState, type SubmitEvent } from "react"
import { useAccount } from "./app"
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
          This key opens your takes, words and settings. Sooth doesn’t have a copy, so if you lose it, nobody can open them again.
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

export function Unlock({ publicKey }: { publicKey: string }) {
  const { me, unlock } = useAccount()
  const [typed, setTyped] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, run] = useBusy()

  const open = (event: SubmitEvent) => {
    event.preventDefault()
    void run(async () => {
      try {
        const identity = await identityFromRecoveryKey(typed)
        if (toBase64(identity.publicKey) === publicKey) return await unlock({ recoveryKey: typed, identity })
        setProblem(`That key is for another account. Look for the one you saved for ${me.email}.`)
      } catch (error) {
        const invalid = error instanceof InvalidRecoveryKeyError
        const incomplete = "That isn’t a whole recovery key. Check for missing or mistyped characters."
        setProblem(invalid ? incomplete : explain(error))
      }
    })
  }

  return (
    <Screen title="Enter your recovery key">
      <form className="inset" onSubmit={open} noValidate>
        <p>
          {replacedFor === me.id
            ? "A key was already made for this account in another window or on another device. Use that one. The " +
              "key you were just shown opens nothing, so throw it away."
            : "Your takes, words and settings are locked, and this browser doesn’t have the key you saved when you first " +
              "signed in."}
        </p>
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
        <button className="primary" disabled={busy}>
          Unlock
        </button>
      </form>
    </Screen>
  )
}
