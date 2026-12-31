import type { LiveAccount } from "@sooth/client/live-account"
import type { LinkedGateway } from "@sooth/client/live-settings"
import { OpenableRow, Row, ToggleRow } from "./row"
import { ConfirmButton, explain, Loading, useLoad, useNotice } from "./ui"

/** The computer that hears and writes in place of Sooth's models, once someone has connected one. */
export function OwnModels({ live, gateway }: { live: LiveAccount; gateway: LinkedGateway }) {
  const { settings } = live
  const say = useNotice()
  const save = (saving: Promise<void>) =>
    saving.catch((error: unknown) => say({ text: `That wasn’t saved. ${explain(error)}`, failed: true }))
  const { name, url, on, meanwhile } = gateway
  return (
    <OpenableRow icon="computer" name="Your own models" value={on ? name : `${name}, off`}>
      <ToggleRow
        icon="power"
        name={`Use ${name}`}
        about="On all your devices."
        on={on}
        change={(on) => void save(settings.changeGateway({ on }))}
      />
      {on && (
        <ToggleRow
          icon="again"
          name="Use Sooth’s models meanwhile"
          about={`When ${name} can’t be reached. Without this, your recording waits on the device until it can.`}
          on={meanwhile}
          change={(meanwhile) => void save(settings.changeGateway({ meanwhile }))}
        />
      )}
      <Row icon="browser" name={name} about={url.replace(/^https?:\/\//, "")}>
        <ConfirmButton
          icon="close"
          label="Disconnect"
          question="Disconnect all devices"
          name={name}
          action={() => save(settings.disconnectGateway())}
        />
      </Row>
      {on && <About key={url} live={live} />}
    </OpenableRow>
  )
}

/** Also whether it can be reached from here. */
function About({ live }: { live: LiveAccount }) {
  const { data, error } = useLoad(live.models.about)
  if (error) return <p className="small">{explain(error)}</p>
  if (!data) return <Loading />
  return (
    <p className="small">
      It hears with {data.speech} and writes with {data.text}.
    </p>
  )
}
