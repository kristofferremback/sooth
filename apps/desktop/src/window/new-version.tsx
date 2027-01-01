import { describeUpdate } from "../shared"
import { sooth, useDesktop } from "./desktop"

export function NewVersion() {
  const { newVersion } = useDesktop()
  if (!newVersion) return null
  return (
    <button className="update" title={`Sooth ${newVersion.version} is out`} onClick={() => sooth.update()}>
      {describeUpdate(newVersion)}
    </button>
  )
}
