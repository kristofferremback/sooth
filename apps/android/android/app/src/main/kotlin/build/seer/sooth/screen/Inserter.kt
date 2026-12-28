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
 */
suspend fun insert(input: InputMethod?, text: String): Boolean {
    val connection = input?.currentInputConnection ?: return false
    val editor = input.currentInputEditorInfo
    // Whoever dictates doesn't dictate a password: the focus moved here since.
    if (editor != null && editor.isPassword()) return false
    val read = {
        if (editor.isReadable()) connection.getSurroundingText(COMPARED_LENGTH, COMPARED_LENGTH, 0)?.state() else null
    }
    val old = read()
    connection.commitText(if (needsSpace(old?.before.orEmpty(), text)) " $text" else text, 1, null)
    if (old == null) return true
    repeat((CHANGE_WITHIN_MS / CHECK_EVERY_MS).toInt()) {
        delay(CHECK_EVERY_MS)
        if (read() != old) return true
    }
    return false
}

private data class FieldState(val text: String, val before: String, val after: String)

private fun SurroundingText.state() = FieldState(text.toString(), before(), after())

fun needsSpace(before: String, text: String): Boolean {
    val last = before.lastOrNull() ?: return false
    val first = text.firstOrNull() ?: return false
    if (last.isWhitespace() || last in OPENING) return false
    return first.isLetterOrDigit() || first in OPENING
}
