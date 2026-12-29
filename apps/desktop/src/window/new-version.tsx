import { sooth, useDesktop } from "./desktop"

export function NewVersion() {
  const { version, newVersion } = useDesktop()
  if (!newVersion) return null
  return (
    <section className="setup inset" aria-labelledby="new-version">
      <h2 id="new-version">Sooth {newVersion} is out</h2>
      <p>You have {version}.</p>
      <button className="primary" onClick={() => sooth.openWeb("/download")}>
        Get the new version
      </button>
    </section>
  )
}
