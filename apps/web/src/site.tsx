import type { ComponentType, MouseEvent } from "react"
import { Download } from "./download"
import { hadNav } from "./nav"
import { Perch } from "./one-stone"
import { Privacy } from "./privacy"
import { Link } from "./router"
import { RunModels } from "./run-models"
import { Transparency } from "./transparency"
import { focusHeading, Title } from "./ui"

/** The website: the pages for anyone, signed in or not. Each is also written out in full, for whoever runs no scripts. */
export const SITE: Record<string, { Page: ComponentType; description: string }> = {
  "/": {
    Page: FrontPage,
    description:
      "You talk and it types, on Mac and Linux, and soon on Android. What you say is stored encrypted, with a key only you have.",
  },
  "/download": {
    Page: Download,
    description:
      "Install Sooth on a Mac or on Linux, and keep it up to date. The Android app is on its way to Google Play.",
  },
  "/own-models": {
    Page: RunModels,
    description:
      "How to run a speech model and a text model on your own Linux or macOS computer, and let Sooth use them.",
  },
  "/transparency": {
    Page: Transparency,
    description:
      "What Sooth’s server, the model companies and whoever runs Sooth get to see when you dictate, and what only you can.",
  },
  "/privacy": {
    Page: Privacy,
    description: "What Sooth keeps about you, who it’s shared with, how long it’s kept, and how you delete it.",
  },
}

const MENU = [
  { name: "Download", href: "/download", pages: ["/download"] },
  { name: "Own models", href: "/own-models", pages: ["/own-models"] },
  { name: "Privacy", href: "/transparency", pages: ["/transparency", "/privacy"] },
]

/** What is after the # of some addresses is still needed. */
function skip(event: MouseEvent): void {
  event.preventDefault()
  focusHeading()
}

/** At the top of the website, and of the app for someone who isn't signed in. */
export function SiteMenu({ pathname }: { pathname: string }) {
  return (
    <>
      <a className="skip" href="#page" onClick={skip}>
        Skip to the page
      </a>
      <Link className="brand" href="/" aria-current={pathname === "/" ? "page" : undefined}>
        Sooth
      </Link>
      <nav aria-label="Website">
        {MENU.map(({ name, href, pages }) => (
          <Link
            key={href}
            href={href}
            aria-current={href === pathname ? "page" : pages.includes(pathname) || undefined}
          >
            {name}
          </Link>
        ))}
      </nav>
      <Perch />
      {!pathname.startsWith("/app") && (
        <Link className="tool" href="/app">
          {hadNav() ? "Open Sooth" : "Sign in"}
        </Link>
      )}
    </>
  )
}

export const SiteFooter = () => (
  <footer>
    <Link href="/privacy">Privacy policy</Link>
    <a href="https://github.com/kristofferremback/sooth">Source code</a>
  </footer>
)

function FrontPage() {
  return (
    <main>
      <div className="hero">
        <Perch />
        <div>
          <Title>Transcription with a cute rock</Title>
          <p className="pitch">You talk and it types.</p>
          <div className="doors">
            <Link className="primary" href="/download">
              Get Sooth
            </Link>
            {!hadNav() && (
              <Link className="tool" href="/app">
                Join the waitlist
              </Link>
            )}
          </div>
        </div>
      </div>
      <div className="facts">
        <section>
          <h2>Types in any app</h2>
          <p>On a Mac and on Linux with X11, and soon on Android.</p>
          <Link href="/download">Download Sooth</Link>
        </section>
        <section>
          <h2>Encrypted</h2>
          <p>Your recordings and texts are stored encrypted with a key only you have. We can’t access them.</p>
          <Link href="/transparency">Who can see what</Link>
        </section>
        <section>
          <h2>Your own models</h2>
          <p>When Sooth uses models on your own computer, all we get of what you say is encrypted.</p>
          <Link href="/own-models">Run your own models</Link>
        </section>
      </div>
    </main>
  )
}
