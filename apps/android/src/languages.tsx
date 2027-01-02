import type { LiveSettings } from "@sooth/client/live-settings"
import { aboutSpokenLanguages, readLanguage, spokenLanguages } from "@sooth/client/listens"
import type { Settings } from "@sooth/protocol"
import { useState } from "react"
import { StyleSheet, View } from "react-native"
import { Button, Field, IconButton, Words } from "./ui"

/** What someone speaks. Sooth learns it from them, or they say it. */
export function Languages(props: {
  live: LiveSettings
  settings: Settings
  save: (saving: Promise<void>) => Promise<boolean>
}) {
  const { live, settings, save } = props
  const [typed, setTyped] = useState("")
  const { language, problem } = readLanguage(typed, settings)
  const add = () => {
    if (!language) return
    setTyped("")
    void save(live.addLanguage(language.code))
  }
  return (
    <View style={styles.all}>
      <Words color="quiet">{aboutSpokenLanguages(settings)}</Words>
      <View>
        {spokenLanguages(settings).map(({ code, name, understood }) => (
          <View key={code} style={styles.row}>
            <View style={styles.fill}>
              <Words>{name}</Words>
              {!understood && (
                <Words size="small" voice="firm" color="quiet">
                  The model that listens now doesn’t understand it.
                </Words>
              )}
            </View>
            <IconButton icon="close" label={`Remove ${name}`} onPress={() => void save(live.removeLanguage(code))} />
          </View>
        ))}
      </View>
      <Field
        label="Add a language"
        problem={problem}
        value={typed}
        onChangeText={setTyped}
        onSubmitEditing={add}
        submitBehavior="submit"
        autoCorrect={false}
      />
      <Button disabled={!language} onPress={add}>
        {language ? `Add ${language.name}` : "Add"}
      </Button>
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  all: { gap: 14 },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 48 },
})
