import { sooth, useDesktop } from "./desktop"

export function NewVersion() {
  const { version, newVersion } = useDesktop()
  if (!newVersion) return null
  return (
    <section className="setup" aria-labelledby="new-version">
      <h2 id="new-version">Sooth {newVersion.version} is out</h2>
      <p>You have {version}.</p>
      {newVersion.ready ? (
        <button className="primary" onClick={() => sooth.restart()}>
          Restart to update
        </button>
      ) : (
        <button className="primary" onClick={() => sooth.openWeb("/download")}>
          Get the new version
        </button>
      )}
    </section>
  )
}
