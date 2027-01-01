package build.seer.sooth.screen

import android.accessibilityservice.InputMethod
import android.view.inputmethod.SurroundingText
import build.seer.sooth.take.PASTE_MARK
import build.seer.sooth.take.areUnspaced
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull

/** An app that hasn't changed its text by then didn't take it. */
private const val CHANGE_WITHIN_MS = 700L

/** An app may have to fetch what it pastes, and nothing may be typed before it is there. */
private const val PASTE_WITHIN_MS = 1_500L
private const val CHECK_EVERY_MS = 25L
private const val COMPARED_LENGTH = 2_000
private const val OPENING = "([{<\"'“‘«„/@#$€£_-–—"
private const val CLOSING = ".,:;!?…)]}>%’”»،؛؟।"

enum class Typed { YES, NO, WITHOUT_PASTE }

/**
 * Types into the field that has the focus, once, and has its app paste at each [PASTE_MARK], as only that gets to know
 * what was copied. [Typed.NO] when any of the text itself didn't arrive there. When that can't be known, because the
 * field doesn't let itself be read, it counts as typed. Blocks, so not for the main thread.
 *
 * Other selected text than [replaces] stays, and nothing is typed: "make this shorter" may not take its place. Null
 * replaces any.
 */
suspend fun insert(input: InputMethod?, text: String, replaces: String?): Typed {
    val connection = input?.currentInputConnection ?: return Typed.NO
    val editor = input.currentInputEditorInfo
    // Whoever dictates doesn't dictate a password: the focus moved here since.
    if (editor != null && editor.isPassword()) return Typed.NO
    val read = {
        if (editor.isReadable()) connection.getSurroundingText(COMPARED_LENGTH, COMPARED_LENGTH, 0)?.state() else null
    }
    val old = read()
    val selected = old?.selected.orEmpty()
    if (replaces != null && selected.isNotBlank() && selected != replaces) return Typed.NO
    var last = old
    val changes: suspend (Long) -> Boolean = { withinMs ->
        val isNew = withTimeoutOrNull(withinMs) {
            var now = read()
            while (now == last) {
                delay(CHECK_EVERY_MS)
                now = read()
            }
            // Null when the field closed as soon as it had the text.
            last = now
            true
        }
        isNew == true || old == null
    }
    var pasted = true
    for ((i, part) in fitted(text, old?.before.orEmpty(), selected).split(PASTE_MARK).withIndex()) {
        if (i > 0) {
            connection.performContextMenuAction(android.R.id.paste)
            if (!changes(PASTE_WITHIN_MS)) pasted = false
        }
        if (part.isEmpty()) continue
        connection.commitText(part, 1, null)
        // A field with one line leaves out line breaks.
        if (old != null && !changes(CHANGE_WITHIN_MS) && part.isNotBlank()) return Typed.NO
    }
    return if (pasted) Typed.YES else Typed.WITHOUT_PASTE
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
    if (last.isWhitespace() || last in OPENING || areUnspaced(before, text)) return false
    return !first.isWhitespace() && first !in CLOSING
}
