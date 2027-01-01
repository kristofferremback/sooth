import { useAccount } from "./account"
import { Link } from "./router"
import { ConfirmButton, explain, Screen, useNotice } from "./ui"

/** Also for whoever isn't signed in: Google Play links here. */
export function WhatDeletingDoes() {
  return (
    <div className="inset prose">
      <p>This can’t be undone. These go at once:</p>
      <ul className="points">
        <li>Your recordings: the sound, what you said and what was written.</li>
        <li>Your words, your instructions and your settings.</li>
        <li>Your email address, also at WorkOS, which signs you in. Your devices and your passkeys.</li>
      </ul>
      <p>
        Sooth keeps how much you used and what it cost, without your email address. Backups can have the rest for a few
        more days, but nobody can read it there, because the keys to it are destroyed.
      </p>
    </div>
  )
}

export function DeleteAccount() {
  const { me, deleteAccount } = useAccount()
  const say = useNotice()
  return (
    <Screen title="Delete your Sooth account">
      <p className="inset">You’re signed in as {me.email}.</p>
      <WhatDeletingDoes />
      <div className="inset tools">
        <ConfirmButton
          label="Delete my account"
          question="Delete it all for good"
          action={() => deleteAccount().catch((error: unknown) => say({ text: explain(error), failed: true }))}
        />
        <Link className="tool" href="/app/settings">
          Keep it
        </Link>
      </div>
    </Screen>
  )
}

export function AccountDeleted() {
  return (
    <Screen title="Your account is deleted">
      <p className="inset">Your devices are signed out. You can uninstall Sooth from them.</p>
    </Screen>
  )
}
