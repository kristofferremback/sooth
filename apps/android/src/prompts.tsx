import type { LiveAccount } from "@sooth/client/live-account"
import type { PromptSetting } from "@sooth/client/live-settings"
import { editPrompt, PROMPT_JOBS, promptProblem, type PromptDrafts, WHAT_ELSE_IS_SENT } from "@sooth/client/prompts"
import type { Settings, SettingsPatch } from "@sooth/protocol"
import { PROMPT_MAX_LENGTH } from "@sooth/protocol/models"
import { useState, type Dispatch, type ReactNode, type SetStateAction } from "react"
import { StyleSheet, useWindowDimensions, View } from "react-native"
import { Loading, Tall } from "./one-stone"
import { useTries } from "./tries"
import { ConfirmButton, Failure, Field, IconButton, StoneFoot, Switch, useLoad, Words } from "./ui"

/** Everything that the models are told, for someone who wants to write it themselves. */
export function WholePrompts(props: {
  name: ReactNode
  live: LiveAccount
  settings: Settings
  drafts: PromptDrafts
  setDrafts: Dispatch<SetStateAction<PromptDrafts>>
  /** Whether it was saved. */
  change: (patch: SettingsPatch) => Promise<boolean>
  close: () => void
}) {
  const { name, live, settings, drafts, setDrafts, change, close } = props
  const { height } = useWindowDimensions()
  const { data: prompts, error, reload } = useLoad(live.models.prompts)
  const [id, setId] = useState<PromptSetting>("tidyUpPrompt")
  const job = PROMPT_JOBS.find((job) => job.id === id)!
  const { sooths, typed, canSave, draft, patch } = editPrompt(id, prompts, settings, drafts)
  const tries = useTries(live, { tidyUpPrompt: typed.trim() })

  const put = async (text: string | null) => {
    if (await change(patch(text))) setDrafts(draft(null))
  }
  // What someone wrote is there without Sooth's own, and so is the way back.
  const canEdit = !!prompts || !!settings[id]
  const isComing = !canEdit && !error
  // It scrolls by itself, so that what is under it stays in reach.
  const maxHeight = Math.max(160, height * 0.3)
  const tools = canEdit && (
    <>
      {typed !== sooths && (
        <ConfirmButton icon="again" label="Back to Sooth’s" question="Lose yours" action={() => put(null)} />
      )}
      <IconButton icon="tick" color="ink" label="Save prompt" disabled={!canSave} onPress={() => void put(typed)} />
    </>
  )
  return (
    <>
      <Tall>
        {name}
        <Switch label="What for" options={PROMPT_JOBS} value={id} onChange={setId} />
        {!canEdit && !!error && <Failure error={error} retry={reload} />}
        {(canEdit || isComing) && (
          <>
            {isComing && (
              <View style={StyleSheet.absoluteFill} pointerEvents="none">
                <Loading />
              </View>
            )}
            <Field
              // Another one starts at its beginning.
              key={`${id} ${isComing}`}
              label="What the model is told"
              problem={isComing ? null : promptProblem(job, typed)}
              editable={!isComing}
              multiline
              fromStart
              maxLength={PROMPT_MAX_LENGTH}
              value={typed}
              onChangeText={(text) => setDrafts(draft(text))}
              autoCapitalize="sentences"
              // Sooth's own fill it.
              style={[styles.field, { maxHeight }, isComing && { height: maxHeight }]}
            />
            <Words size="small" voice="firm" color="quiet" style={styles.about}>
              {job.about} {WHAT_ELSE_IS_SENT}
            </Words>
            {id === "tidyUpPrompt" && tries.list}
          </>
        )}
      </Tall>
      <StoneFoot close={close} tools={tools}>
        {canEdit && id === "tidyUpPrompt" && tries.button}
      </StoneFoot>
    </>
  )
}

const styles = StyleSheet.create({
  field: { minHeight: 120, textAlignVertical: "top" },
  about: { marginTop: 10 },
})
