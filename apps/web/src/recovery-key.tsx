import { ApiRequestError } from "@sooth/client"
import { createRecoveryKey, identityFromRecoveryKey, InvalidRecoveryKeyError, toBase64 } from "@sooth/crypto"
import { useEffect, useState, type SubmitEvent } from "react"
import { useAccount } from "./app"
import { CopyButton, explain, Failure, Field, Loading, Screen, useBusy, useLoad, useNotice } from "./ui"

/** Capitals, spaces and the letters that look like digits don't matter when typing part of a key. */
const plain = (typed: string) =>
  typed.toUpperCase().replace(/[\s-]/g, "").replaceAll("O", "0").replace(/[IL]/g, "1")

/** Set when another window made a key first, so the one shown here must not be kept. */
let replaced = false

export function MakeKey() {
  const { api, me, unlock, refresh, signOut } = useAccount()
  const { data: key, error, reload } = useLoad(createRecoveryKey)
  const say = useNotice()
  const [typed, setTyped] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, run] = useBusy()

  const save = (event: SubmitEvent) => {
    event.preventDefault()
    if (plain(typed) !== key!.slice(-4)) {
      return setProblem("That doesn’t match the end of the key. Check what you saved.")
    }
    setProblem(null)
    void run(async () => {
      const identity = await identityFromRecoveryKey(key!)
      const publicKey = toBase64(identity.publicKey)
      try {
        await api.setPublicKey(publicKey).catch(async (error: unknown) => {
          if (!(error instanceof ApiRequestError && error.status === 409)) throw error
          // It is ours when an earlier answer got lost on the way.
          replaced = (await api.me()).publicKey !== publicKey
        })
        if (replaced) await refresh()
        else await unlock(identity)
      } catch (error) {
        setProblem(explain(error))
      }
    })
  }

  return (
    <Screen title="Save your recovery key">
      <div className="inset">
        <p>
          This key opens your recordings. Sooth doesn’t have a copy, so if you lose it, nobody can open them again.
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
              <CopyButton className="primary" text={key} label="Copy key" />
              <DownloadKey text={key} />
            </div>
            <form onSubmit={save} noValidate>
              <Field label="Once it’s saved, type its last four characters" problem={problem}>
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
              <button className="primary" disabled={busy}>
                Continue
              </button>
            </form>
          </>
        )}
        <p className="quiet apart">
          Signed in as {me.email}.{" "}
          <button
            className="inline"
            onClick={() => signOut().catch((error: unknown) => say({ text: explain(error), failed: true }))}
          >
            Sign out
          </button>
        </p>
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
        if (toBase64(identity.publicKey) === publicKey) return await unlock(identity)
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
          {replaced
            ? "A key was already made for this account in another window or on another device. Use that one. The " +
              "key you were just shown opens nothing, so throw it away."
            : "Your takes are locked, and this browser doesn’t have the key you saved when you first signed in."}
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
          Open my takes
        </button>
      </form>
    </Screen>
  )
}
