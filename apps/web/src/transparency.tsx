import { SOURCE_URL, sourceVersion } from "@sooth/protocol"
import { Link } from "./router"
import { Screen, Section } from "./ui"

const version = sourceVersion(process.env.COMMIT!)

/** Also for whoever isn't signed in: they may want to read it first. Has to stay true when the server changes. */
export function Transparency() {
  return (
    <Screen title="Who can see what">
      <Section title="Only you">
        <ul className="points">
          <li>Your recordings: the sound, what you said and what was written.</li>
          <li>Your words, your snippets, your instructions and your prompts.</li>
          <li>How many words you’ve said and how long that took, which your devices count.</li>
          <li>Where your own models are and what lets your devices in there, if you connected any.</li>
        </ul>
        <p>
          All of it is stored encrypted. Only your recovery key opens it, and the server never gets that key in a form it can read. So
          whoever runs this server can’t open it either, and can’t help you if you lose the key.
        </p>
      </Section>
      <Section title="The server, while you talk">
        <p>
          To turn your voice into text, the server has to hear it. Until the recording is saved it has the sound, the
          text, your words, languages and instructions, and what your device sends along to get names right and to change what you
          selected: the app you’re in, the text around your cursor, the text you’ve selected and names on the screen.
        </p>
        <p>
          Of a snippet it gets only the phrase that you say, and it doesn’t get what you’ve copied: your device puts both
          in after the server is done. When you dictate more in the same place, they’re part of the text around your
          cursor.
        </p>
        <p>
          After it has typed something, your phone or Mac watches that field for up to three minutes. When you put other
          words in the place of up to three that Sooth wrote, the server gets both and the sentence they’re in, to tell
          whether there is a name to learn. It gets nothing else from this watching.
        </p>
        <p>
          On your phone and computer you can switch off reading the screen under Settings. Then your device sends
          nothing along with new recordings, and doesn’t learn from what you correct. You can also switch off only the
          learning. Pasting what you’ve copied is off until you switch it on.
        </p>
        <p>
          When you try your instructions on earlier recordings, your device opens those and sends the same along again,
          but not the sound. Nothing new is saved.
        </p>
        <p>It keeps this in memory only. It doesn’t write it to a disk or a log, and saves the recording encrypted.</p>
      </Section>
      <Section title="The companies that do the work">
        <ul className="points">
          <li>
            Speech to text: the company whose model you chose gets the sound, your words, your languages and the names on the screen. With
            “Only my voice” on, it also tells the voices in the recording apart. The server drops the quieter ones and
            keeps nothing about anyone’s voice. What they say before you do can still get to the tidy-up.
          </li>
          <li>
            Tidy-up: the text, your words, instructions and phrases, and what your device sent along go through OpenRouter to a
            company that runs the model you chose, and so do your corrections. For GPT that’s OpenAI and for Claude it’s Anthropic, or for either of
            them Google, Amazon or Microsoft. OpenRouter is told to only use companies that don’t collect what they get.
          </li>
        </ul>
        <p>Those don’t get your name or email address from Sooth. What they do with the rest is up to their terms.</p>
        <p>
          WorkOS signs you in, so it knows your email address and when you signed in. If you use Google, Google knows that
          too, and WorkOS gets the name and picture you have there. They get nothing else from Sooth.
        </p>
      </Section>
      <Section title="If you use your own models">
        <p>
          Your devices send the sound and everything else to the computer you connected, and not to this server or those
          companies. That computer encrypts the recording with your key, and your device brings it here. This server then
          only sees when you recorded something, for how long, and that it was with your own models.
        </p>
        <p>
          A device without your recovery key, or with an older version of Sooth, doesn’t know about your models and uses
          Sooth’s. So do all of them while yours can’t be reached, but only if you chose that.
        </p>
      </Section>
      <Section title="Whoever runs this server">
        <ul className="points">
          <li>Your email address, your devices and when they were last used, and your passkeys, but not what they encrypt.</li>
          <li>Who is on the waitlist: their email address and since when.</li>
          <li>The name and picture you have at Google, if you sign in with it.</li>
          <li>How many words, snippets and pinned recordings you have, and when they changed.</li>
          <li>When you recorded something, for how long, and with which models.</li>
          <li>
            How much you’ve used and what it cost, also for recordings that you’ve deleted. That stays when you delete
            your account, without your email address.
          </li>
          <li>When something breaks: what kind of error it was, and on which phone. Never what you said.</li>
        </ul>
        <p>
          <Link href="/app/usage">See what was counted for you</Link>
        </p>
      </Section>
      <Section title="What you have to trust">
        <p>
          Whoever runs this server could change it to keep what passes through while you talk, or change this website to
          take your key. The encryption protects what’s stored, also if the server is broken into, but it can’t rule that out.
        </p>
        <p>
          A device that you remove gets nothing new, but it still has your key and what it had already.
        </p>
        <p>
          The server encrypts its own records too, such as your email address and the date of each recording, with a key for
          each account and each recording. When you delete a recording or your account, its key is deleted, and about ten
          minutes later in the backup too, so nobody can read what’s left of it there. On the database’s own disk, traces
          of a deleted key can stay until something else is written over them. Older versions of your words,
          snippets and settings, and devices you removed, are gone from the backups within three days.
        </p>
        <p>
          You can <Link href="/app/delete-account">delete your account</Link> with everything in it.
        </p>
      </Section>
      <Section title="Check it yourself">
        <p>
          <a href={SOURCE_URL}>All of Sooth’s code is open</a>, so anyone can read what it does with your voice.{" "}
          {version ? (
            <>
              This website says it was made from <a href={version.url}>version {version.short}</a>.
            </>
          ) : (
            "This website can’t say which version of the code it was made from."
          )}
        </p>
      </Section>
    </Screen>
  )
}
