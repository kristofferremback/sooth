import { areUnspaced } from "@sooth/protocol/writing"

const OPENING = "([{<\"'“‘«„/@#$€£_-–—"
const CLOSING = ".,:;!?…)]}>%’”»،؛؟।"

/**
 * With a space in front when it would otherwise stick to the word before the cursor. In place of selected words, it gets
 * the space around them that was selected too, and no other: they may have been inside **these**.
 */
export function joinTo({ before, selected }: { before: string; selected: string }, text: string): string {
  const [, start = spaceBetween(before, text), end = ""] = /^(\s*)\S(?:.*\S)?(\s*)$/s.exec(selected) ?? []
  return start + text + end
}

function spaceBetween(before: string, text: string): string {
  const last = [...before].at(-1)
  const first = [...text][0]
  if (!last || !first || /\s/.test(last) || OPENING.includes(last) || areUnspaced(before, text)) return ""
  return /\s/.test(first) || CLOSING.includes(first) ? "" : " "
}
