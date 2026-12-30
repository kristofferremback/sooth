package build.seer.sooth.screen

import android.accessibilityservice.InputMethod
import android.view.inputmethod.SurroundingText
import kotlinx.coroutines.delay

/** An app that hasn't changed its text by then didn't take it. */
private const val CHANGE_WITHIN_MS = 700L
private const val CHECK_EVERY_MS = 25L
private const val COMPARED_LENGTH = 2_000
private const val OPENING = "([{<\"'“‘«„/@#$€£_-–—"

/**
 * Types into the field that has the focus, once. False when nothing arrived there. When that can't be known, because
 * the field doesn't let itself be read, it counts as typed. Blocks, so not for the main thread.
 *
 * Other selected text than [replaces] stays, and nothing is typed: "make this shorter" may not take its place. Null
 * replaces any.
 */
suspend fun insert(input: InputMethod?, text: String, replaces: String?): Boolean {
    val connection = input?.currentInputConnection ?: return false
    val editor = input.currentInputEditorInfo
    // Whoever dictates doesn't dictate a password: the focus moved here since.
    if (editor != null && editor.isPassword()) return false
    val read = {
        if (editor.isReadable()) connection.getSurroundingText(COMPARED_LENGTH, COMPARED_LENGTH, 0)?.state() else null
    }
    val old = read()
    val selected = old?.selected.orEmpty()
    if (replaces != null && selected.isNotBlank() && selected != replaces) return false
    connection.commitText(fitted(text, old?.before.orEmpty(), selected), 1, null)
    if (old == null) return true
    repeat((CHANGE_WITHIN_MS / CHECK_EVERY_MS).toInt()) {
        delay(CHECK_EVERY_MS)
        if (read() != old) return true
    }
    return false
}

private data class FieldState(val text: String, val before: String, val selected: String, val after: String)

private fun SurroundingText.state() = FieldState(text.toString(), before(), selected(), after())

/**
 * With a space in front when it would otherwise stick to the word before the cursor. In place of selected words, it gets
 * the space around them that was selected too, and no other: they may have been inside **these**.
 */
fun fitted(text: String, before: String, selected: String): String {
    if (selected.isBlank()) return if (needsSpace(before, text)) " $text" else text
    return selected.takeWhile(Char::isWhitespace) + text + selected.takeLastWhile(Char::isWhitespace)
}

private fun needsSpace(before: String, text: String): Boolean {
    val last = before.lastOrNull() ?: return false
    val first = text.firstOrNull() ?: return false
    if (last.isWhitespace() || last in OPENING) return false
    return first.isLetterOrDigit() || first in OPENING
}
