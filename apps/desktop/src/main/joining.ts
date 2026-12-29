const OPENING = "([{<\"'“‘«„/@#$€£_-–—"

/** With a space in front when it would otherwise stick to the word before the cursor. */
export function joinTo(before: string, text: string): string {
  const last = [...before].at(-1)
  const first = [...text][0]
  if (!last || !first || /\s/.test(last) || OPENING.includes(last)) return text
  return /[\p{L}\p{N}]/u.test(first) || OPENING.includes(first) ? ` ${text}` : text
}
