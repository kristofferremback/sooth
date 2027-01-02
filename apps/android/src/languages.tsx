import type { LiveSettings } from "@sooth/client/live-settings"
import { aboutSpokenLanguages, spokenLanguages, suggestLanguages } from "@sooth/client/listens"
import type { Settings } from "@sooth/protocol"
import { useState } from "react"
import { StyleSheet, View } from "react-native"
import { Icon } from "./icon"
import { Field, IconButton, Press, Words } from "./ui"

/** What someone speaks. Sooth learns it from them, or they say it. */
export function Languages(props: {
  live: LiveSettings
  settings: Settings
  save: (saving: Promise<void>) => Promise<boolean>
}) {
  const { live, settings, save } = props
  const [typed, setTyped] = useState("")
  const { suggestions, problem } = suggestLanguages(typed, settings)
  const add = (code: string) => {
    setTyped("")
    void save(live.addLanguage(code))
  }
  return (
    <View style={styles.all}>
      <Field
        label="Add a language"
        problem={problem}
        value={typed}
        onChangeText={setTyped}
        onSubmitEditing={() => suggestions[0] && add(suggestions[0].code)}
        submitBehavior="submit"
        autoCorrect={false}
      />
      {typed.trim() ? (
        <View>
          {suggestions.map(({ code, name }) => (
            <Press
              key={code}
              accessibilityRole="button"
              accessibilityLabel={`Add ${name}`}
              onPress={() => add(code)}
              style={styles.row}
            >
              <Words style={styles.fill}>{name}</Words>
              <View style={styles.icon}>
                <Icon name="add" />
              </View>
            </Press>
          ))}
        </View>
      ) : (
        <>
          <Words color="quiet" style={styles.about}>
            {aboutSpokenLanguages(settings)}
          </Words>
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
                <IconButton
                  icon="close"
                  label={`Remove ${name}`}
                  onPress={() => void save(live.removeLanguage(code))}
                />
              </View>
            ))}
          </View>
        </>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  all: { gap: 14 },
  icon: { width: 44, alignItems: "center" },
  // In line with what is typed in the field.
  about: { paddingLeft: 18 },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 48, paddingLeft: 18 },
})
