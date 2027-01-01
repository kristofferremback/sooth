import { ApiRequestError } from "@sooth/client"
import { unlockAccount } from "@sooth/client/link-device"
import {
  createRecoveryKey,
  identityFromRecoveryKey,
  InvalidRecoveryKeyError,
  normalizeRecoveryKey,
  toBase64,
} from "@sooth/crypto"
import { useEffect, useRef, useState, type ReactNode, type SubmitEvent } from "react"
import { useAccount } from "./account"
import { LinkBrowser } from "./link-browser"
import { createPasskey, isAlreadyThere, isCancelled, openWithPasskey, UnfitPasskeyError } from "./passkey"
import { navigate } from "./router"
import { CopyButton, explain, Failure, Field, Loading, Screen, useBusy, useLoad, useNotice } from "./ui"

/** The account for which another window made a key first, so the one shown here must not be kept. */
let replacedFor: string | null = null

export function MakeKey() {
  const { api, me, unlock, refresh, signOut } = useAccount()
  const { data: key, error, reload } = useLoad(createRecoveryKey)
  const say = useNotice()

  /** A password manager would replace the key of the account with this one. */
  const mayStore = async () => {
    if ((await api.me()).publicKey === null) return true
    replacedFor = me.id
    await refresh()
    return false
  }
  const register = async () => {
    const identity = await identityFromRecoveryKey(key!)
    const publicKey = toBase64(identity.publicKey)
    await api.setPublicKey(publicKey).catch(async (error: unknown) => {
      if (!(error instanceof ApiRequestError && error.code === "public_key_set")) throw error
      // It is ours when an earlier answer got lost on the way.
      if ((await api.me()).publicKey !== publicKey) replacedFor = me.id
    })
    if (replacedFor === me.id) await refresh()
    else await unlock({ recoveryKey: key!, identity })
  }

  const account = (
    <p className="quiet">
      Signed in as {me.email}.{" "}
      <button
        className="inline"
        onClick={() => signOut().catch((error: unknown) => say({ text: explain(error), failed: true }))}
      >
        Sign out
      </button>
    </p>
  )
  if (key) {
    return (
      <SaveKey
        recoveryKey={key}
        warning="Don’t reload the page: that makes a new key, and the one you saved would open nothing."
        mayStore={mayStore}
        saved={register}
      >
        {account}
      </SaveKey>
    )
  }
  return (
    <Screen title="Save your recovery key">
      <div className="inset">
        {error ? <Failure error={error} retry={reload} /> : <Loading>Making your key</Loading>}
        {account}
      </div>
    </Screen>
  )
}

/** For the key that this browser has already. */
export function SaveKeyAgain() {
  const { key } = useAccount()
  return <SaveKey recoveryKey={key!.recoveryKey} saved={async () => navigate("/app/settings")} />
}

/** Shows the key, and calls `saved` once someone has shown that they have it. */
function SaveKey(props: {
  recoveryKey: string
  warning?: string
  mayStore?: () => Promise<boolean>
  saved: () => Promise<void>
  children?: ReactNode
}) {
  const { recoveryKey, warning, mayStore, saved, children } = props
  const { me } = useAccount()
  const say = useNotice()
  const [step, setStep] = useState<"show" | "store" | "fill" | "type">("show")
  const [typed, setTyped] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, run] = useBusy()

  const go = (to: typeof step) => {
    setStep(to)
    setTyped("")
    setProblem(null)
  }
  const prepare = () =>
    run(async () => {
      try {
        if (!mayStore || (await mayStore())) go("store")
      } catch (error) {
        say({ text: explain(error), failed: true })
      }
    })
  const store = (event: SubmitEvent) => {
    event.preventDefault()
    // Password managers take this for a finished sign-in, and offer to save what was in the form.
    history.replaceState(null, "", location.href)
    go("fill")
  }
  const check = (event: SubmitEvent) => {
    event.preventDefault()
    const right = step === "fill" ? recoveryKey : recoveryKey.slice(-4)
    if (normalizeRecoveryKey(typed) !== normalizeRecoveryKey(right)) {
      const wrong =
        step === "fill"
          ? "That isn’t your key. If your password manager doesn’t have it, look at the key again and save it another way."
          : "That doesn’t match the end of the key. Check what you saved, or look at the key again."
      return setProblem([wrong, warning].filter(Boolean).join(" "))
    }
    setProblem(null)
    void run(() => saved().catch((error: unknown) => setProblem(explain(error))))
  }
  const back = (
    <button type="button" className="tool" onClick={() => go("show")}>
      Show the key again
    </button>
  )

  if (step === "store") {
    return (
      <Screen key={step} title="Save it in your password manager">
        <div className="inset">
          <p>
            Press Save, and your password manager offers to keep the key as your password for Sooth. If it doesn’t,
            look at the key again, copy it and add it there yourself.
          </p>
          <form method="post" onSubmit={store}>
            <KeyField email={me.email} fill={recoveryKey} onChange={setTyped} problem={null} />
            <div className="tools">
              <button className="primary" disabled={!typed}>
                Save
              </button>
              {back}
            </div>
          </form>
          {children}
        </div>
      </Screen>
    )
  }
  if (step !== "show") {
    return (
      <Screen key={step} title="Check that you saved it">
        <div className="inset">
          {step === "fill" && <p>Let your password manager fill in the key, so you know that it’s there.</p>}
          <form method="post" onSubmit={check} noValidate>
            {step === "fill" ? (
              <KeyField email={me.email} onChange={setTyped} problem={problem} />
            ) : (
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
            )}
            <div className="tools">
              <button className="primary" disabled={busy}>
                Continue
              </button>
              {back}
            </div>
          </form>
          {children}
        </div>
      </Screen>
    )
  }
  return (
    <Screen key={step} title="Save your recovery key">
      <div className="inset">
        <p>
          This key opens your recordings, words and settings. Sooth can’t open them without it, so if you lose it, they can
          stay encrypted for good.
        </p>
        <p className="key" aria-label="Recovery key">
          {recoveryKey.split("-").map((group, i) => (
            <span key={i}>{group} </span>
          ))}
        </p>
        <div className="tools">
          <CopyButton text={recoveryKey} label="Copy key" />
          <DownloadKey text={recoveryKey} />
        </div>
        <button className="primary" disabled={busy} onClick={prepare}>
          Save in your password manager
        </button>
        <button className="tool" onClick={() => go("type")}>
          I’ve saved it
        </button>
        {children}
      </div>
    </Screen>
  )
}

/**
 * The key as the password of the account, which is what password managers can save and fill in. React doesn't get to
 * set the value: it would make it the default one as well, and Firefox doesn't offer to save a field's default.
 */
function KeyField(props: {
  email: string
  /** To be saved. Without it the field is for a key that was saved before. */
  fill?: string
  onChange: (value: string) => void
  problem: string | null
}) {
  const { email, fill, onChange, problem } = props
  const input = useRef<HTMLInputElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (!fill) return
    const enter = () => {
      input.current!.value = fill
      onChange(fill)
    }
    // On Android a password manager only saves what changed in a field after it got the focus.
    const timers = [setTimeout(() => input.current!.focus()), setTimeout(enter, 300)]
    return () => timers.forEach(clearTimeout)
  }, [])
  return (
    <>
      <input hidden readOnly id="username" name="username" autoComplete="username" value={email} />
      <Field label="Recovery key" problem={problem}>
        {(field) => (
          <span className="secret">
            <input
              {...field}
              ref={input}
              className="key"
              type={visible ? "text" : "password"}
              name="password"
              onChange={(event) => onChange(event.target.value)}
              autoComplete={fill ? "new-password" : "current-password"}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
            <button type="button" className="tool" onClick={() => setVisible(!visible)}>
              {visible ? "Hide" : "Show"}
            </button>
          </span>
        )}
      </Field>
    </>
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
    const identity = await unlockAccount(publicKey, recoveryKey)
    if (!identity) throw new OtherAccountError()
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
        setPasskeyProblem(
          isCancelled(error)
            ? "No passkey was used. If yours isn’t offered here, use one of the other ways."
            : "That passkey can’t unlock Sooth here. Use one of the other ways.",
        )
      }
    })

  return (
    <Screen title="Unlock this browser">
      <div className="inset">
        <p>
          {replacedFor === me.id
            ? "A key was already made for this account in another window or on another device. Use that one. The " +
              "key you were just shown opens nothing, so throw it away."
            : "Your recordings, words and settings are encrypted, and this browser doesn’t have your key yet."}{" "}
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
        <form method="post" onSubmit={open} noValidate>
          <KeyField email={me.email} onChange={setTyped} problem={problem} />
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
          A passkey opens your recordings, words and settings in your other browsers with your fingerprint, face or screen
          lock. The server gets an encrypted copy of your recovery key that only the passkey can open. Keep the key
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

const INSTEAD = "In Settings you can save your recovery key in your password manager instead."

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
            "This passkey can’t encrypt anything, so it’s of no use here. You can delete it where your passkeys are kept. " +
              INSTEAD,
          )
        } else if (isAlreadyThere(error)) setProblem("You already have a passkey for Sooth there.")
        else if (isCancelled(error)) {
          setProblem(`The passkey wasn’t set up. It was cancelled, or this browser couldn’t finish. ${INSTEAD}`)
        } else setProblem(explain(error))
      }
    })
  return { add, busy, problem }
}
