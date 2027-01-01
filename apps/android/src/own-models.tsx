import type { LiveAccount } from "@sooth/client/live-account"
import type { LinkedGateway } from "@sooth/client/live-settings"
import { StyleSheet, useWindowDimensions, View } from "react-native"
import { Icon } from "./icon"
import { sizes } from "./look"
import { ToggleRow } from "./row"
import { explain } from "./server"
import { ConfirmButton, useLoad, Words } from "./ui"

/** The computer that hears and writes in place of Sooth's models, once someone has connected one. */
export function OwnModels(props: {
  live: LiveAccount
  gateway: LinkedGateway
  save: (saving: Promise<void>) => Promise<boolean>
}) {
  const { live, gateway, save } = props
  const { settings } = live
  const { name, url, on, meanwhile } = gateway
  return (
    <View style={styles.rows}>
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
          about={`When ${name} can’t be reached. Without this, your recording waits on the phone until it can.`}
          on={meanwhile}
          change={(meanwhile) => void save(settings.changeGateway({ meanwhile }))}
        />
      )}
      <View style={styles.row}>
        <Icon name="browser" color="voice" size={20} />
        <View style={styles.fill}>
          <Words>{name}</Words>
          <Words size="small" voice="firm" color="quiet">
            {url.replace(/^https?:\/\//, "")}
          </Words>
          {on && <About key={url} live={live} />}
        </View>
        <ConfirmButton
          icon="close"
          label="Disconnect"
          question="Disconnect all devices"
          name={name}
          action={() => save(settings.disconnectGateway())}
        />
      </View>
    </View>
  )
}

/** Also whether it can be reached from here. */
function About({ live }: { live: LiveAccount }) {
  const { data, error } = useLoad(live.models.about)
  const { fontScale } = useWindowDimensions()
  // The answer usually takes two lines.
  const style = { minHeight: 2 * sizes.small.lineHeight * fontScale }
  return (
    <Words size="small" voice="firm" color="quiet" accessibilityLiveRegion="polite" style={style}>
      {data ? `It hears with ${data.speech} and writes with ${data.text}.` : error ? explain(error) : "Looking for it"}
    </Words>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  rows: { marginHorizontal: -14 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 48,
    paddingLeft: 14,
    paddingRight: 6,
    paddingVertical: 4,
  },
})
