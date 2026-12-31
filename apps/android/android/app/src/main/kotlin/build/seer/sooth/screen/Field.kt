package build.seer.sooth.screen

import android.accessibilityservice.InputMethod
import android.text.InputType
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.SurroundingText
import build.seer.sooth.take.CONTEXT_TEXT_MAX
import build.seer.sooth.take.Field

private val TEXT_PASSWORDS = setOf(
    InputType.TYPE_TEXT_VARIATION_PASSWORD,
    InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD,
    InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD,
)

fun EditorInfo.isPassword(): Boolean {
    val variation = inputType and InputType.TYPE_MASK_VARIATION
    return when (inputType and InputType.TYPE_MASK_CLASS) {
        InputType.TYPE_CLASS_TEXT -> variation in TEXT_PASSWORDS
        InputType.TYPE_CLASS_NUMBER -> variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD
        else -> false
    }
}

/** Whether someone would dictate into it, rather than fill in a number, a date, an address or a password. */
fun EditorInfo.isForWords(): Boolean =
    inputType and InputType.TYPE_MASK_CLASS == InputType.TYPE_CLASS_TEXT && !isPassword() &&
        inputType and InputType.TYPE_MASK_VARIATION != InputType.TYPE_TEXT_VARIATION_URI

/** Password fields give their text in the clear, so a field that doesn't say what it is may not be read either. */
fun EditorInfo?.isReadable(): Boolean =
    this != null && inputType and InputType.TYPE_MASK_CLASS != 0 && !isPassword()

/** Null when there is none that lets itself be read. Blocks, so not for the main thread. */
fun InputMethod?.readField(): Field? {
    val connection = this?.currentInputConnection
    if (connection == null || !currentInputEditorInfo.isReadable()) return null
    val text = connection.getSurroundingText(CONTEXT_TEXT_MAX, CONTEXT_TEXT_MAX, 0) ?: return null
    return Field(text.before(), text.selected() + text.after())
}

/** The text without what is selected, which typing would replace. */
fun SurroundingText.before(): String = text.substring(0, minOf(selectionStart, selectionEnd).coerceIn(0, text.length))

fun SurroundingText.selected(): String {
    val start = minOf(selectionStart, selectionEnd).coerceIn(0, text.length)
    return text.substring(start, maxOf(selectionStart, selectionEnd).coerceIn(start, text.length))
}

fun SurroundingText.after(): String = text.substring(maxOf(selectionStart, selectionEnd).coerceIn(0, text.length))
