import { useEffect, useState } from "react"
import { BackHandler, Linking, PermissionsAndroid, StyleSheet, View, type Permission } from "react-native"
import NativeSooth, { type SoothState } from "./NativeSooth"
import { Button, Step, Title, Words } from "./ui"

type StepName = "microphone" | "accessibility" | "notifications" | "battery"

/** The first thing that Sooth still needs, or null when it has everything that wasn't skipped. */
export function missingStep(state: SoothState): StepName | null {
  const skipped = (step: StepName) => state.skippedSteps.includes(step)
  if (!state.microphone) return "microphone"
  if (state.accessibility !== "on") return "accessibility"
  if (!state.notifications && !skipped("notifications")) return "notifications"
  if (!state.batteryExempt && !skipped("battery")) return "battery"
  return null
}

export function SetUp({ step, stuck, refresh }: { step: StepName; stuck: boolean; refresh: () => void }) {
  if (step === "microphone") {
    return (
      <PermissionStep
        key={step}
        permission={PermissionsAndroid.PERMISSIONS.RECORD_AUDIO}
        title="Let Sooth hear you"
        why="It listens only from your tap on the bubble until you finish."
        button="Allow the microphone"
        refused="Android won’t ask about the microphone again. Turn it on yourself, under Permissions in the app’s settings."
        refresh={refresh}
      />
    )
  }
  if (step === "accessibility") return stuck ? <Stuck /> : <Accessibility />
  if (step === "notifications") {
    return (
      <PermissionStep
        key={step}
        permission={PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS}
        title="Hear about late texts"
        why="When the connection is bad, your text can take a while. A notification tells you when it’s ready."
        button="Allow notifications"
        refused="Android won’t ask about notifications again. Turn them on yourself, under Notifications in the app’s settings."
        refresh={refresh}
        skip={() => NativeSooth.skipStep(step)}
      />
    )
  }
  return (
    <Step>
      <Title>Keep the bubble around</Title>
      <Words>
        To save battery, Android may close Sooth and take the bubble away. It won’t if Sooth may run in the background.
      </Words>
      <View style={styles.buttons}>
        <Button primary onPress={() => NativeSooth.askForBatteryExemption()}>
          Let it run
        </Button>
        <Button onPress={() => NativeSooth.skipStep(step)}>Skip</Button>
      </View>
    </Step>
  )
}

function PermissionStep(props: {
  permission: Permission
  title: string
  why: string
  button: string
  refused: string
  refresh: () => void
  skip?: () => void
}) {
  const { permission, title, why, button, refused, refresh, skip } = props
  const [blocked, setBlocked] = useState(false)
  const ask = async () => {
    const answer = await PermissionsAndroid.request(permission)
    setBlocked(answer === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN)
    refresh()
  }
  return (
    <Step>
      <Title>{title}</Title>
      <Words accessibilityLiveRegion="polite">{blocked ? refused : why}</Words>
      <View style={styles.buttons}>
        <Button primary onPress={blocked ? () => Linking.openSettings() : ask}>
          {blocked ? "Open the app’s settings" : button}
        </Button>
        {skip && <Button onPress={skip}>Skip</Button>}
      </View>
    </Step>
  )
}

const openAccessibility = () => Linking.sendIntent("android.settings.ACCESSIBILITY_SETTINGS")

function Accessibility() {
  const [greyedOut, setGreyedOut] = useState(false)
  useEffect(() => {
    if (!greyedOut) return
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      setGreyedOut(false)
      return true
    })
    return () => subscription.remove()
  }, [greyedOut])

  if (greyedOut) {
    return (
      <Step key="greyed-out">
        <Title>If the switch is greyed out</Title>
        <Words>Android blocks it for apps that didn’t come from a store. You can lift that for Sooth:</Words>
        <Steps
          steps={[
            "In the accessibility settings, tap the greyed-out switch once and close the message.",
            "Open Sooth’s app info.",
            "Tap the three dots in the corner, then Allow restricted settings.",
            "Come back here and try the switch again.",
          ]}
        />
        <View style={styles.buttons}>
          <Button primary onPress={() => Linking.openSettings()}>
            Open app info
          </Button>
          <Button onPress={() => setGreyedOut(false)}>Back</Button>
        </View>
      </Step>
    )
  }
  return (
    <Step key="accessibility">
      <Title>Let Sooth type for you</Title>
      <Words>This is what lets the bubble float over your apps and type where your cursor is.</Words>
      <Words style={styles.next}>
        While you record, Sooth also reads names on the screen and the text around your cursor. It sends them to the
        server so that names are spelled right. It never reads password fields.
      </Words>
      <Words style={styles.next}>
        In the settings, look for <Words voice="strong">Sooth bubble</Words> under Installed apps or Downloaded apps.
      </Words>
      <View style={styles.buttons}>
        <Button primary onPress={openAccessibility}>
          Open accessibility settings
        </Button>
        <Button onPress={() => setGreyedOut(true)}>The switch is greyed out</Button>
      </View>
    </Step>
  )
}

function Stuck() {
  return (
    <Step key="stuck">
      <Title>The bubble has stopped working</Title>
      <Words>
        Android has it switched on, but doesn’t let it do anything. Switch <Words voice="strong">Sooth bubble</Words> off and on
        again, under Installed apps or Downloaded apps.
      </Words>
      <View style={styles.buttons}>
        <Button primary onPress={openAccessibility}>
          Open accessibility settings
        </Button>
      </View>
    </Step>
  )
}

function Steps({ steps }: { steps: string[] }) {
  return (
    <View style={styles.steps}>
      {steps.map((step, i) => (
        <View key={step} style={styles.step} accessible>
          <Words color="quiet" style={styles.number}>
            {i + 1}
          </Words>
          <Words style={styles.stepText}>{step}</Words>
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  buttons: { flexDirection: "row", flexWrap: "wrap", columnGap: 24, rowGap: 8, marginTop: 24 },
  next: { marginTop: 12 },
  steps: { marginTop: 16, gap: 10 },
  step: { flexDirection: "row" },
  number: { minWidth: 28 },
  stepText: { flex: 1 },
})
