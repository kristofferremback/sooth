import { useState } from "react"
import { Linking, PermissionsAndroid, StyleSheet, View, type Permission } from "react-native"
import NativeSooth, { type SoothState } from "./NativeSooth"
import { Button, Step, Title, useBack, Words } from "./ui"

type StepName = "microphone" | "typing" | "accessibility" | "notifications" | "battery"

/** The first thing that Sooth still needs, or null when it has everything that wasn't skipped. */
export function missingStep(state: SoothState): StepName | null {
  const skipped = (step: StepName) => state.skippedSteps.includes(step)
  if (!state.microphone) return "microphone"
  if (state.accessibility === "stuck") return "accessibility"
  const floats = state.accessibility === "on"
  if (!floats && !state.keyboard) return "typing"
  // Also when Android switched it off by itself.
  if (!floats && state.bubbleShown) return "accessibility"
  if (!state.notifications && !skipped("notifications")) return "notifications"
  if (floats && !state.batteryExempt && !skipped("battery")) return "battery"
  return null
}

export function SetUp({ step, state, refresh }: { step: StepName; state: SoothState; refresh: () => void }) {
  if (step === "microphone") {
    return (
      <PermissionStep
        key={step}
        permission={PermissionsAndroid.PERMISSIONS.RECORD_AUDIO}
        title="Let Sooth hear you"
        why="It listens only from your tap on the stone until you finish."
        button="Allow the microphone"
        refused="Android won’t ask about the microphone again. Turn it on yourself, under Permissions in the app’s settings."
        refresh={refresh}
      />
    )
  }
  if (step === "accessibility") {
    if (state.accessibility === "stuck") return <Stuck />
    return <Accessibility backName="Only use the keyboard" back={() => NativeSooth.setBubbleShown(false)} />
  }
  if (step === "typing") return <Typing />
  if (step === "notifications") {
    return (
      <PermissionStep
        key={step}
        permission={PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS}
        title="Hear about late texts"
        why={`When the connection is bad, your text can take a while. A notification tells you when it’s ready.${
          state.accessibility === "on"
            ? ""
            : " If you close the keyboard while you talk, a notification also lets you finish."
        }`}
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
        To save battery, Android may close Sooth and take the bubble away. To stop that, open the app’s settings, tap
        “App battery usage” or “Battery usage”, and let Sooth run in the background without limits.
      </Words>
      <View style={styles.buttons}>
        <Button primary onPress={() => Linking.openSettings()}>
          Open the app’s settings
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

/** What the stone lies in or beside. Someone can have both later. */
function Typing() {
  const [way, setWay] = useState<"keyboard" | "bubble" | null>(null)
  const back = () => setWay(null)
  useBack(way !== null, back)
  const choose = (way: "keyboard" | "bubble") => {
    NativeSooth.setBubbleShown(way === "bubble")
    setWay(way)
  }
  if (way === "keyboard") return <Keyboard back={back} />
  if (way === "bubble") return <Accessibility backName="Back" back={back} />
  return (
    <Step key="typing">
      <Title>How do you want to use Sooth?</Title>
      <Words style={styles.option}>As a keyboard</Words>
      <Words color="quiet">
        A low one, with the stone in it and no letters. You switch to it when you want to talk. It needs no other
        permissions.
      </Words>
      <Button primary style={styles.choose} onPress={() => choose("keyboard")}>
        Use the keyboard
      </Button>
      <Words style={styles.option}>As a bubble</Words>
      <Words color="quiet">
        The stone floats next to the keyboard you already have. It can also read names on the screen and learn the ones
        you correct. For that, Sooth needs Android’s accessibility permission.
      </Words>
      <Button primary style={styles.choose} onPress={() => choose("bubble")}>
        Use the bubble
      </Button>
    </Step>
  )
}

function Keyboard({ back }: { back: () => void }) {
  return (
    <Step key="keyboard">
      <Title>Switch on the Sooth keyboard</Title>
      <Words>Android opens a list of your keyboards. Switch on Sooth there, and come back.</Words>
      <Words style={styles.next}>
        Android warns that a keyboard can collect all you type. This one has no letters to type with. When you talk,
        Sooth also sends the text around your cursor and what you’ve selected to the server, so that your text fits in.
        It never reads password fields, and you can switch this off in the settings.
      </Words>
      <View style={styles.buttons}>
        <Button primary onPress={() => NativeSooth.setKeyboard(true)}>
          Open keyboard settings
        </Button>
        <Button onPress={back}>Back</Button>
      </View>
    </Step>
  )
}

function Accessibility({ backName, back }: { backName: string; back: () => void }) {
  const [greyedOut, setGreyedOut] = useState(false)
  useBack(greyedOut, () => setGreyedOut(false))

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
        While you record, Sooth also reads names on the screen, the text around your cursor and what you’ve selected. It
        sends them to the server so that names are spelled right and you can say how to change what you selected. It
        never reads password fields.
      </Words>
      <Words style={styles.next}>
        For up to three minutes after it typed something, Sooth watches that field, to learn the names you correct. You
        can switch this and the reading off in the settings.
      </Words>
      <Words style={styles.next}>
        In the settings, look for “Sooth bubble” under Installed apps or Downloaded apps.
      </Words>
      <View style={styles.buttons}>
        <Button primary onPress={() => NativeSooth.openAccessibility()}>
          Open accessibility settings
        </Button>
        <Button onPress={() => setGreyedOut(true)}>The switch is greyed out</Button>
        <Button onPress={back}>{backName}</Button>
      </View>
    </Step>
  )
}

function Stuck() {
  return (
    <Step key="stuck">
      <Title>The bubble has stopped working</Title>
      <Words>
        Android has it switched on, but doesn’t let it do anything. Switch “Sooth bubble” off and on again, under
        Installed apps or Downloaded apps.
      </Words>
      <View style={styles.buttons}>
        <Button primary onPress={() => NativeSooth.openAccessibility()}>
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
  option: { marginTop: 24 },
  choose: { marginTop: 12 },
  steps: { marginTop: 16, gap: 10 },
  step: { flexDirection: "row" },
  number: { minWidth: 28 },
  stepText: { flex: 1 },
})
