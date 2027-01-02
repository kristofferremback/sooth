# Sooth

Sooth is transcription with a cute rock. You talk, it types: cleaned-up text when you stop, and live words while you
speak if you pick a model that gives them. This repository has the server, its web app and a command line client. People sign in with Google or with a
code by email, both through WorkOS: those an owner invited, or anyone when the server gives away an hour a month
(`FREE_MONTHLY_USD`). Without that, everyone else gets on a waitlist that owners see in the settings. Only Google's test
devices, which try each release of the Android app, get in without an invite. They can't transcribe anything then.

- `apps/server`: the server
- `apps/web`: the web app: recordings, words, settings, usage, devices and invites
- `apps/cli`: the `sooth` command
- `apps/android`: the Android app
- `apps/desktop`: the app for macOS and Linux
- `apps/gateway`: lets the apps use speech and text models on a computer of your own
- `packages/client`: connects to the server, for the CLI, the web app and the desktop app
- `packages/protocol`: messages, API types and settings shared by all of them
- `packages/crypto`: encryption and the recovery key

## Encryption

Your account has a key pair. The public key is on the server and can only encrypt. The private key is your recovery key: it
is made in your browser, never sent to the server, and is the only thing that unlocks your recordings, words and
settings. If you lose it, nobody can open them again, including whoever runs the server.

When a dictation is done, the server encrypts its audio and text with your public key and stores only the encrypted version.
Reading and searching recordings happens on your own device.

Your custom words, your snippets, your instructions and prompts for the cleanup, which recordings you pinned, your choice
of models, how to reach your own ones and how many words you've said each month, with how long that took, are encrypted by
your devices before the server gets them, each as a piece of its own. When one changes, your other devices get that piece
and not the rest. A device without the recovery key can dictate, but without your words, snippets and settings.

A snippet is a phrase you say and a text that takes its place, such as "my email address". The server and the models only
get the phrases. They leave a mark where you said one, and your device puts the text there. "Paste here" works the same
way with whatever you copied last, once you switch it on under Settings on that device. What is stored of a recording
has the marks and not the texts. A text that is already in the field you write in is screen text like any other.

On a phone or a Mac, Sooth learns from corrections. For up to three minutes after typing it watches that text, on the
device. When you change up to three words in it for others, those, the old ones and their sentence go to the server and the
cleanup model, which only says whether there is a name or a rare word in it. If there is, the device adds it to your
words, with what it was misheard as. You can undo that at once, and switch all of it off under Settings on that device.

You rarely have to type the recovery key:

- A new device or browser makes a key pair for one time and puts the public half in the link that lets it in, after the
  `#`, which browsers never send to the server. A browser that is unlocked encrypts the recovery key with it when you press
  Allow, and the server passes that on without being able to open it. The short code alone isn't enough for this.
- A passkey can encrypt a copy of the recovery key, which the server keeps. Only the passkey opens it. Your browser, phone
  or password manager holds the passkey, and has to support its PRF extension.
- A password manager can save the recovery key as your password for Sooth, and fill it in when a browser asks for it.

Removing a device stops it from getting anything new. It keeps the key and what it already has.

What the server can see:

- While you dictate, and until the recording is saved: the audio, the text, your words, phrases and settings, and any
  screen text the app sends along, which you can switch off on each device. It has to, to transcribe. They are kept in
  memory only, never written to disk or logs. The same goes for earlier recordings when you try your
  instructions on them: their text and the screen text saved with them, but not their audio. And to what you correct,
  with its sentence.
- Always: your email address, your devices and when each was last used, your passkeys (never their secrets), how many
  custom words, snippets and pinned recordings you have and when they changed, and each recording's date, duration, size
  and models.
- For every request to a provider: whose it was, when, the model, how much audio or how many tokens, and the cost. This is
  kept when a recording is deleted, and without your email address when you delete your account. You see your own under
  Settings, and an owner sees everyone's.
- When something goes wrong in the Android app: the kind of error, where in the code it was, why Android ended the app,
  and the phone's model and version. Never anything you said. The server writes these to its logs.

The server also encrypts everything personal in its database with keys of its own, such as your email address, the names of
your devices and the date of each recording. Only what it counted for usage is stored in the open, by account. Every
account and every recording has its own key. The backups have one copy of the keys, which each new backup replaces. So when
deleting a recording or an account deletes its key, every copy in a backup becomes unreadable too, within about ten
minutes. On the database's own disk, traces of a deleted key can stay until Postgres writes over them.

The transcription provider you choose hears the audio and gets your words list and languages. OpenRouter and the cleanup model get the
text, your words list and the screen text, unless cleanup is off. What they keep is up to them.

With "Only my voice" on, the transcription provider also says which words come from the same voice. The server puts that
together with how loud each word is, keeps the loudest speaker's words and drops the others. Until you say something,
someone else is the loudest, so their words can reach the cleanup, but they are gone from the result. It has no voice
print: it doesn't know who you are, only who is loudest, and it keeps nothing about a voice. It works with the live models
of ElevenLabs and Soniox. The audio is saved whole.

So this protects what is stored. It does not protect you from a server that has been changed to record what passes
through it.

## Local development

You need [Bun](https://bun.sh) 1.3, ffmpeg and Postgres 18, which `compose.yaml` runs in Docker.

```sh
bun install
docker compose up -d
cp .env.example .env    # then fill in OPENROUTER_API_KEY and at least one transcription key
bun run dev
```

Then open http://localhost:3000. There is no sign-in here, and reloading the page picks up changes to the web
app. In production the server serves what `bun run build` made.

The tests need no keys. They need Google Chrome, and `pg_dump` and `pg_restore` of Postgres 18 for those of the backup.
Each makes a database of its own in the Postgres from `compose.yaml`, or the one in `TEST_DATABASE_URL`, and drops it
again:

```sh
bun test
bun run typecheck
```

## Command line

Run it with `bun apps/cli/src/index.ts`, or build a single file at `apps/cli/dist/sooth`:

```sh
bun run --cwd apps/cli build
```

It needs ffmpeg to read audio files.

```sh
sooth login                        # allow it in a browser, which also hands over your recovery key
sooth transcribe memo.m4a          # any audio or video file up to an hour
sooth list
sooth search "release notes"
sooth show 3f9a2c10
sooth compare 3f9a2c10             # the same recording through other models
sooth words add Threa getUserById
sooth languages add Swedish English
sooth snippets add "my email address" you@example.com
sooth settings level light
sooth settings only-my-voice on
sooth settings instructions "Never end with a period."
```

`sooth --help` lists every command, and each one has its own `--help`. With `--json` a command prints one JSON document.
The exit code is 0 when it worked, 1 when it failed and 2 when the command was mistyped.

On a machine without a browser, open the URL somewhere else. If that browser isn't unlocked, `sooth login` asks for the
recovery key. `sooth login --key-file PATH` reads the key from a file, or pipe it in. With `--no-key` you can
transcribe, but without your words and settings, and not open recordings; `sooth key` adds the key later.

The token and recovery key are stored in `~/.config/sooth/credentials.json`, readable only by you. `sooth logout` deletes
them.

## Desktop

Hold the shortcut (fn, control and option on a Mac, control and alt on Linux), talk, let go, and the text lands where
your cursor is. Two taps keep it going without the keys, and a click on the stone works too. When there is nowhere to
type, the text is copied. Select some text first, and what you say replaces it, or changes it: “make this shorter”,
“turn it into a list”, “translate it to French”. Changing it doesn't work on Linux.

It is an Electron app, with a small helper for what Electron can't do: noticing that keys are held, pasting, and reading
the names on your screen. That is Swift on a Mac (`helper/mac`) and C on Linux (`helper/x11`), and both speak the same
lines. On Linux it needs X11, can't read the screen or what is selected, and doesn't notice that it is locked.

Your token and recovery key are in a file that only the app can unlock, with a key in your Mac's keychain or your Linux
desktop's keyring. Without a keyring, the file is only kept from other users of the computer. When the Mac app updates
itself, macOS doesn't let the new version use the old one's key. So until the new one starts, they are in the keychain
themselves, where other programs of the same user could ask for them.

You need Xcode's command line tools, or on Linux gcc with `libx11-dev`, `libxi-dev` and `libxtst-dev`. From
`apps/desktop`:

```sh
bun run start       # against sooth.seer.build, or the server in SOOTH_SERVER
bun run package     # after bun run build: out/ gets the app, and on Linux a .deb
```

`bun test apps/desktop` drives the app that was built last, with real keys and a real Chrome to write in. On Linux that
also needs `xvfb`, `xfwm4` and `xdotool`, and `node node_modules/electron/install.js` in `apps/desktop` once. On a Mac
it needs a packaged app that is allowed to use the microphone and to control the computer: see the workflow for how.

The workflow "Signed desktop app", which every desktop release runs, makes `sooth.dmg` and `sooth.deb`, and `sooth.zip` with the
Mac app for its updates. The Mac app is signed with a certificate of our own and Apple hasn't checked it, so macOS
refuses to open it the first time. Allow it under System Settings, Privacy & Security, with Open Anyway.

## Your own models

The gateway is a small program for Linux and macOS that takes the server's place while you dictate. It runs next to a
speech model and a text model of yours, and the apps send it what they would otherwise send to the server. The audio and
the text then never reach the server, OpenRouter or a transcription provider.

[Run your own models](https://sooth.seer.build/own-models) has the ways to run them, how to connect the gateway, and
what to do when something is wrong. To have an agent do it, give it
[the same page as Markdown](https://sooth.seer.build/own-models.md). The page is
[apps/web/src/run-models.tsx](apps/web/src/run-models.tsx).

`setup` shows a link. The browser that opens it asks before it connects the computer, and then every device of your
account knows it, as a piece that the server can't open. `sooth-gateway --help` lists the other commands, such as `link
NAME` for someone else's account and `unlink NAME` to cut one off.

- **Away:** when a device can't reach the gateway, the recording waits on that device until it can. "Use Sooth's models
  meanwhile" under Settings sends it the usual way instead. That is off until someone switches it on.
- **Encryption:** the gateway makes its own certificate, and the link carries it, so the apps trust that one and no other.
  With `--no-tls` it uses plain HTTP, for behind a proxy with a certificate of its own or inside a network that already
  encrypts.
- **What is stored:** the gateway encrypts each recording with the account's public key and gives it to the device, which
  passes it to the server. It deletes its own copy then, or after a week when no device came for it. It logs no words.
- **What doesn't work with it:** a browser, which can only connect it, "Only my voice", and a device without the recovery
  key, which uses Sooth's models. So does an app from before 0.11.

Under "Whole prompts" in Settings, anyone can replace what the models are told, for Sooth's models and their own. A small
model gets short prompts from the gateway when `setup` finds that it gets lost in Sooth's, and sees only what was said:
not your words, what is on the screen, or which app you are in.

From a checkout, `bun apps/gateway/src/index.ts` is the same program.

## Android

Tap a text field in any app and a bubble appears with the keyboard. Tap it, talk, tap the checkmark, and the text lands
in the field. It works without the app being open: the bubble, recording and typing are Kotlin, and React Native only
draws the app's own screens.

There is also a Sooth keyboard, for more room to read while you talk. It has the stone in the middle with your words
above it, and a spacebar, delete, enter and a way back to your other keyboard around it. Hold the bubble to switch to it,
also in the middle of a recording.

The bubble needs Android's accessibility permission. The keyboard works without it, and then can't read names on the
screen or learn the ones you correct.

You need JDK 17 and the Android SDK (`JAVA_HOME`, `ANDROID_HOME`). From `apps/android/android`:

```sh
./gradlew assembleDebug                      # for https://sooth.seer.build
./gradlew assembleDebug -PsoothServer=URL    # for another server
./gradlew testDebugUnitTest                  # takes and terms, against the real server with fake providers
```

A release build is signed when `soothSigning` names a properties file, best kept outside the repository, with
`storeFile`, `storePassword`, `keyAlias` and `keyPassword`. Android only updates an app that has the same signature, so
don't lose the key.

```sh
./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a -PsoothSigning=/path/to/signing.properties
```

Google Play takes a bundle instead, which every Android release sends it. By hand it's the same command with
`bundleRelease`, from a commit that wasn't uploaded before.

The workflow "Signed Android app" builds and signs both on GitHub. To check that an APK came out of it, and from which
commit:

```sh
gh attestation verify sooth.apk --repo kristofferremback/sooth
```

The device tests drive an emulator (`emulator-5584`, or `SOOTH_EMULATOR`) with Android 13 or later. They install the
app anew each time, and need a build for the server they start:

```sh
./gradlew assembleDebug -PsoothServer=http://10.0.2.2:47810
bun run --cwd ../ test:device
```

## Releases

Publish a release on GitHub with a new tag on `main`. The desktop app and the Android app have versions of their own:

- `v1.2.3` is the desktop app, for Mac and Linux.
- `android-v1.2.3` is the Android app.

A desktop release also has the gateway, for `apps/web/src/public/gateway.sh` to install. The workflow "Release" builds and
signs the app with that version and attaches the files. If something fails, run the
failed jobs again within a day, or all of them later.

A desktop release stays a pre-release until its files are there, so that sooth.seer.build/download keeps offering the one
before. For a Mac it offers `apps/web/src/public/install.sh`, which gets the newest one from GitHub: the app isn't
notarized, and macOS stops it when a browser has downloaded it. The desktop app asks its server a few times a day whether
there is a newer version, and says so once. On a Mac it has `sooth.zip` ready by then, and becomes it when someone
restarts or quits Sooth. macOS only allows that when both are signed with the same certificate, so don't lose that one
either.

Publish an Android release as a pre-release and leave it one, because the download page and the desktop app follow
GitHub's latest release. It needs a newer commit than the last one: Google Play takes each only once, so running all
jobs again after an upload that worked fails there. The workflow also sends its `sooth.aab` to the internal test on
Google Play, from where Play Console can take it further. It signs in to Google as this repository, so there is no key
to keep.

## Deployment

Three things run next to each other, and `.env.example` describes their variables:

- **Postgres 18.** It has everything but the audio, which is in an S3 bucket. It also has the keys, so don't let anything
  else back up its volume, and use a bucket that doesn't keep old versions. Otherwise deleting isn't for good.
- **The server**, from the Dockerfile. It stores nothing itself, so several can run at once, and a new one can start before
  the old one stops. It needs a health check on `/healthz` and 30 seconds to stop: takes that are finished get 10 to be
  saved.
- **The backup**, from `apps/backup/Dockerfile`: a job for every ten minutes, with `DATABASE_URL` and the bucket's
  variables. It asks Postgres how many rows have changed and is done in a moment when none have. Otherwise it puts a
  dump of the database under `backups/` in the bucket, and the keys beside it. Once a day it restores the newest one into a
  temporary database and reads everything in it. It fails when something is wrong, and says what in its log.
  With `ALERT_URL` it also tells you, at most once an hour while it keeps failing. That is the address of an incoming
  webhook in Slack, or in something that takes the same, such as Threa. It can't tell when the job doesn't start at all.

A dump is deleted two days after there is a newer one. The newest stays.

### When the database is lost

The bucket has the audio and everything else up to ten minutes before. A lost key can't be replaced, so the job refuses to
back up another database over the one it knows, or one that has lost all its accounts.

1. Start an empty Postgres 18, and stop the servers.
2. Run the backup's image once with the argument `restore` and the new `DATABASE_URL`. From then on that database is the
   one that gets backed up. If this is cut short, start again with an empty database.
3. Start the servers with the same `DATABASE_URL`. With another `SESSION_SECRET` people have to sign in again in their
   browsers. Railway has the variables; keep a copy of them somewhere else too.

What was deleted stays deleted. Audio of the minutes that are lost stays in the bucket, but nothing knows of it any more.
To only try it, use a copy of the bucket, or the real backup stops.

After moving the database some other way, such as to a newer Postgres, run the image once with `accept`.

The page about who can see what names the commit that the web app was built from, and the Android app names its own under
Settings. A build with changes that aren't committed says that it doesn't know.

## License

[MIT](LICENSE). The font is [Commissioner](apps/web/src/public/OFL.txt), under the SIL Open Font License.
