import type { LiveAccount } from "@sooth/client/live-account"
import type { PromptSetting } from "@sooth/client/live-settings"
import {
  describePrompts,
  editPrompt,
  PROMPT_JOBS,
  promptProblem,
  type PromptDrafts,
  WHAT_ELSE_IS_SENT,
} from "@sooth/client/prompts"
import type { Settings, SettingsPatch } from "@sooth/protocol"
import { PROMPT_MAX_LENGTH } from "@sooth/protocol/models"
import { useState, type Dispatch, type SetStateAction } from "react"
import { OpenableRow } from "./row"
import { useTries } from "./tries"
import { ConfirmButton, Failure, Field, Loading, Switch, useBusy, useLoad } from "./ui"

interface PromptsProps {
  live: LiveAccount
  settings: Settings
  change: (patch: SettingsPatch) => Promise<void>
}

/** Everything that the models are told, for someone who wants to write it themselves. */
export function Prompts(props: PromptsProps) {
  const [drafts, setDrafts] = useState<PromptDrafts>({})
  return (
    <OpenableRow
      icon="code"
      name="Whole prompts"
      value={Object.keys(drafts).length ? "Not saved yet" : describePrompts(props.settings)}
      onClose={() => props.live.tries.clear()}
      chooses
    >
      <Editor {...props} drafts={drafts} setDrafts={setDrafts} />
    </OpenableRow>
  )
}

function Editor(props: PromptsProps & { drafts: PromptDrafts; setDrafts: Dispatch<SetStateAction<PromptDrafts>> }) {
  const { live, settings, change, drafts, setDrafts } = props
  const { data: prompts, error, reload } = useLoad(live.models.prompts)
  const [id, setId] = useState<PromptSetting>("tidyUpPrompt")
  const [saving, save] = useBusy()
  const job = PROMPT_JOBS.find((job) => job.id === id)!
  const { sooths, typed, canSave, draft, patch } = editPrompt(id, prompts, settings, drafts)
  const tries = useTries(live, { tidyUpPrompt: typed.trim() })
  // What someone wrote is there without Sooth's own, and so is the way back.
  const missing = !prompts && !settings[id]
  if (missing && error) {
    return (
      <>
        <Switch label="What for" options={PROMPT_JOBS} value={id} onChange={setId} />
        <Failure error={error} retry={reload} />
      </>
    )
  }

  const put = (text: string | null) =>
    save(async () => {
      await change(patch(text))
      setDrafts(draft(null))
    })
  return (
    <>
      <form
        className="instructions"
        onSubmit={(event) => {
          event.preventDefault()
          void put(typed)
        }}
      >
        <Switch label="What for" options={PROMPT_JOBS} value={id} onChange={setId} />
        {missing && <Loading />}
        <Field label="What the model is told" problem={missing ? null : promptProblem(job, typed)}>
          {(field) => (
            <textarea
              {...field}
              key={id}
              rows={14}
              disabled={missing}
              maxLength={PROMPT_MAX_LENGTH}
              value={typed}
              onChange={(event) => setDrafts(draft(event.target.value))}
            />
          )}
        </Field>
        <p className="small">
          {job.about} {WHAT_ELSE_IS_SENT}
        </p>
        <div className="tools">
          <button className="primary" disabled={saving || !canSave}>
            Save prompt
          </button>
          {id === "tidyUpPrompt" && tries.button}
          {typed !== sooths && <ConfirmButton label="Back to Sooth’s" question="Lose yours" action={() => put(null)} />}
        </div>
      </form>
      {id === "tidyUpPrompt" && tries.list}
    </>
  )
}
