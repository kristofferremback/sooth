import { SOURCE_URL } from "@sooth/protocol"
import { Link } from "./router"
import { Screen, Section } from "./ui"

/** What we promise by law, so the date below changes with every word. Google Play links here. */
export function Privacy() {
  return (
    <Screen title="Privacy policy">
      <div className="inset prose">
        <p>1 January 2027</p>
        <p>
          Sooth turns what you say into text. It’s made and run by Kristoffer Remback in Sweden, who is responsible for
          your data. Questions or requests: <Email />.
        </p>
        <p>
          This covers the Sooth apps for Android, Mac and Linux, the command line program, the gateway for your own
          models and sooth.seer.build.
        </p>
      </div>
      <Section title="What Sooth uses while you dictate">
        <ul className="points">
          <li>The sound from your microphone, from when you start until you stop.</li>
          <li>
            The app you’re in, the text around your cursor, the text you’ve selected and names on the screen, so that
            names are spelled right, the text fits in and you can say how to change what you selected. On Android, Sooth
            reads this through the accessibility service, and on a Mac through the Accessibility permission, which macOS
            27.3 calls System & App Protection Override. The Sooth keyboard for Android works without that service, and
            then it doesn’t get the names on the screen. On Linux it only gets the name of the app. You can switch this
            off in the app’s settings.
          </li>
          <li>Your own words, your instructions or prompts, the phrases of your snippets and your choice of models.</li>
        </ul>
        <p>
          The text of a snippet isn’t sent to us: your device puts it where you said its phrase. The same goes for what
          you’ve copied, which “paste here” puts in your text once you’ve switched that on. When you dictate more in the
          same place, both are part of the text around your cursor.
        </p>
        <p>
          After Sooth has typed something, your phone or Mac watches that field for up to three minutes, to see whether
          you correct it. That stays on your device, except when you put other words in the place of up to three that
          Sooth wrote. Then it sends us those, what you put there and the sentence they’re in, so that a name we got
          wrong can go into your words. It never does this in password fields, and you can switch it off in the app’s
          settings.
        </p>
        <p>
          When you try your instructions on earlier recordings, your device opens those and sends us all of this again,
          except the sound.
        </p>
        <p>
          The server needs the rest to write your text. It keeps it in memory until the recording is saved, and never
          writes it to a disk or a log unencrypted.
        </p>
      </Section>
      <Section title="With your own models">
        <p>
          You can connect a computer with your own speech model and text model. Your devices then send all of the above
          there instead of to us, and the companies that run models get none of it. That computer gives the recording
          back encrypted, and your device sends us only that, with what we need for the list under “What we can see”. Whoever runs that computer can see what goes through it, and
          is responsible for it.
        </p>
        <p>
          When you choose to use Sooth’s models while yours can’t be reached, everything goes the usual way during that
          time. So it does from a device without your recovery key or with an older version of Sooth, which don’t know
          about your models.
        </p>
      </Section>
      <Section title="What is stored encrypted">
        <ul className="points">
          <li>
            Your recordings: the sound, what you said, what was written, and the words and screen text used for it.
          </li>
          <li>
            Your words and what they were misheard as, your languages, snippets, instructions, prompts, pinned recordings and
            choice of models, and how your devices reach your own models if you connected any.
          </li>
          <li>
            How many words you’ve said each month and how long that took. Your devices count them. What was counted stays
            when you delete a recording, and goes when you delete your account.
          </li>
        </ul>
        <p>
          Only your recovery key opens these. We don’t have it, so we can’t read them, or get them back if you lose the
          key.
        </p>
      </Section>
      <Section title="What we can see">
        <ul className="points">
          <li>
            Your email address, which we get when you sign in with Google, or from you if you ask for a code by email. We
            don’t get your password. With Google, we can also see the name and picture you have there, but we don’t use
            them.
          </li>
          <li>If you’re on the waitlist: your email address and when you joined.</li>
          <li>Your devices and passkeys: their names, and when a device was last used.</li>
          <li>
            When you recorded something, for how long and with which models, what it cost, and how many words,
            snippets and pinned recordings you have.
          </li>
          <li>If the app fails: the kind of error, and your phone’s model and Android version. Never what you said.</li>
          <li>Web requests, which our hosting company logs and which can include your IP address.</li>
          <li>
            If you ask for a code by email: your email address, for up to 20 minutes. For about a day we also keep a
            scrambled form of it and of your IP address, so that nobody can send lots of them.
          </li>
        </ul>
        <p>
          We use this to run Sooth, keep to its limits and costs, and fix problems. There are no ads or trackers, and we
          don’t sell your data. The website uses cookies only to sign you in.
        </p>
      </Section>
      <Section title="Who else gets data">
        <ul className="points">
          <li>
            The speech company whose model you chose gets the sound, your words, your languages and names from the screen. That’s one of{" "}
            <a href="https://elevenlabs.io/privacy-policy">ElevenLabs</a>,{" "}
            <a href="https://deepgram.com/privacy">Deepgram</a>,{" "}
            <a href="https://www.assemblyai.com/legal/privacy-policy">AssemblyAI</a> and{" "}
            <a href="https://soniox.com/policies/privacy-policy">Soniox</a>. When you switch on “Only my voice”, we also ask
            it to tell the voices in a recording apart. We compare how loud each word is ourselves, and don’t keep
            anything that could recognise you or someone else by voice. Soniox’s standard model takes the sound as a file,
            which we delete there as soon as the text is ready.
          </li>
          <li>
            The company that runs the tidy-up model you chose gets the text, your words, instructions and phrases, and
            what was read from the screen. It also gets the corrections described above. For GPT that’s{" "}
            <a href="https://openai.com/policies/privacy-policy/">OpenAI</a>, and for Claude it’s <a href="https://www.anthropic.com/legal/privacy">Anthropic</a>, or for either of them{" "}
            <a href="https://cloud.google.com/terms/cloud-privacy-notice">Google</a>,{" "}
            <a href="https://aws.amazon.com/privacy">Amazon</a> or{" "}
            <a href="https://privacy.microsoft.com/en-us/privacystatement">Microsoft</a>, who run them too.
          </li>
          <li>
            <a href="https://openrouter.ai/privacy">OpenRouter</a> passes all that on and picks which of those companies
            it goes to, so it gets it too. We tell it to use only companies that don’t collect user data. If you turn
            tidy-up off, none of this is sent.
          </li>
          <li>
            <a href="https://railway.com/legal/privacy">Railway</a> runs the server, and{" "}
            <a href="https://www.cloudflare.com/privacypolicy/">Cloudflare</a> stores the encrypted recordings and backups.
            Both store them in the EU.
          </li>
          <li>
            <a href="https://workos.com/legal/privacy">WorkOS</a> signs you in and keeps an account for you with your
            email address and when you signed in. If you use <a href="https://policies.google.com/privacy">Google</a>,
            WorkOS also gets your IP address, and the name and picture you have there. If you ask for a code by email and
            don’t use it, we delete the address there again.
          </li>
          <li>
            <a href="https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement">
              GitHub
            </a>{" "}
            has the files of the Mac and Linux apps and of the gateway, and gets your IP address when you download one.
            The Mac app downloads new versions of itself.
          </li>
        </ul>
        <p>
          Sooth doesn’t give the speech company, OpenRouter or the companies behind it your name or email address. Some
          of these companies handle data outside the EU, including in the US, and how long they keep it is up to their
          own terms.
        </p>
      </Section>
      <Section title="How long we keep it">
        <ul className="points">
          <li>Recordings, words, snippets and settings: until you delete them or your account.</li>
          <li>
            When you delete a recording or your account, the keys to it are deleted at once, and in the backup about
            ten minutes later. Backups can have what’s left for up to three days, but nobody can read it.
          </li>
          <li>
            Older versions of your words, snippets and settings can be in backups for up to three days, still encrypted.
          </li>
          <li>
            Your place on the waitlist: until we invite you or you ask us to take you off. An invite works for a
            week, and is deleted some time after that if you don’t use it.
          </li>
          <li>Error reports and web logs: up to 30 days.</li>
          <li>
            How much was used and what it cost: we keep this after you delete your account, without your email address.
          </li>
        </ul>
      </Section>
      <Section title="Deleting your account">
        <p>
          You can <Link href="/app/delete-account">delete it here</Link>. Your recordings, words, snippets, settings, email
          address, devices and passkeys go at once, and so does your account at WorkOS.
        </p>
      </Section>
      <Section title="Your rights">
        <p>
          You can ask for a copy of your data, or ask us to correct it, delete it or stop using it. Write to <Email />.
          We use your data because Sooth can’t work without it, and because we need to keep the service safe and its
          costs under control. If you’re unhappy with how we handle it, you can complain to the Swedish privacy
          authority, <a href="https://www.imy.se/en/">IMY</a>.
        </p>
        <p>Sooth isn’t meant for children under 13.</p>
      </Section>
      <Section title="Safety">
        <p>
          Everything is sent over an encrypted connection, except to a gateway that was set up without encryption by
          whoever runs it. <a href={SOURCE_URL}>The code is open</a>, so anyone can
          check what it does. <Link href="/transparency">Who can see what</Link> explains what the encryption can and can’t
          protect you from.
        </p>
      </Section>
      <Section title="Changes">
        <p>If this changes, we’ll update this page and its date.</p>
      </Section>
    </Screen>
  )
}

const Email = () => <a href="mailto:sooth@seer.build">sooth@seer.build</a>
