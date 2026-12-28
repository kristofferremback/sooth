package build.seer.sooth.fields

import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.util.Log
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView

/**
 * `field` is `text`, `password`, `number`, `address` or `none`, and `text` is already in it. Every change is logged for
 * the tests.
 */
class FieldsActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val kind = intent.getStringExtra("field") ?: "text"
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            fitsSystemWindows = true
            setPadding(48, 48, 48, 48)
        }
        setContentView(column)
        // The darkest ground that the bubble has to stand out from.
        if (resources.configuration.isNightModeActive) column.setBackgroundColor(Color.BLACK)
        val label = TextView(this).apply {
            text = "Did you ask Anna Karlsson about getUserById?"
            textSize = 18f
            setPadding(0, 0, 0, 48)
        }
        column.addView(label)
        if (kind == "none") return
        val field = EditText(this).apply {
            inputType = when (kind) {
                "password" -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
                "address" -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
                "number" -> InputType.TYPE_CLASS_NUMBER
                else -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            }
            setText(intent.getStringExtra("text").orEmpty())
            setSelection(length())
            addTextChangedListener(LogText)
        }
        column.addView(field, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        field.requestFocus()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && currentFocus != null) window.insetsController?.show(WindowInsets.Type.ime())
    }

    private object LogText : TextWatcher {
        override fun beforeTextChanged(text: CharSequence, start: Int, count: Int, after: Int) = Unit

        override fun onTextChanged(text: CharSequence, start: Int, before: Int, count: Int) = Unit

        override fun afterTextChanged(text: Editable) {
            Log.i("SoothFields", "[$text]")
        }
    }
}
