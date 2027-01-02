package build.seer.sooth.screen

import android.accessibilityservice.InputMethod
import android.inputmethodservice.InputMethodService
import android.text.InputType
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.SurroundingText

/** A field that Sooth can type into. Android has the same for services and for keyboards, but as two types. */
interface Input {
    val editor: EditorInfo?

    /** Up to [length] characters on both sides of the cursor. Blocks, so not for the main thread. */
    fun read(length: Int): SurroundingText?

    fun type(text: String)

    fun paste()
}

fun InputMethod.input(): Input? {
    val connection = currentInputConnection ?: return null
    return object : Input {
        override val editor = currentInputEditorInfo

        override fun read(length: Int) = connection.getSurroundingText(length, length, 0)

        override fun type(text: String) = connection.commitText(text, 1, null)

        override fun paste() = connection.performContextMenuAction(android.R.id.paste)
    }
}

/** Android also answers with a connection when nothing has the focus, and what is typed there gets lost. */
fun InputMethodService.input(): Input? {
    val field: EditorInfo? = currentInputEditorInfo
    if (!currentInputStarted || field == null || field.inputType == InputType.TYPE_NULL) return null
    val connection = currentInputConnection ?: return null
    return object : Input {
        override val editor = field

        override fun read(length: Int) = connection.getSurroundingText(length, length, 0)

        override fun type(text: String) {
            connection.commitText(text, 1, null)
        }

        override fun paste() {
            connection.performContextMenuAction(android.R.id.paste)
        }
    }
}
