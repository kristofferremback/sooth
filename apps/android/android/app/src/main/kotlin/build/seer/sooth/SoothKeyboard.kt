package build.seer.sooth

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.inputmethodservice.InputMethodService
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.InputMethodManager
import build.seer.sooth.bubble.KeyboardBar
import build.seer.sooth.bubble.Look

/** A keyboard that leaves most of the screen to the app: no letters, and the bubble's stone in it. */
class SoothKeyboard : InputMethodService() {
    private var bar: KeyboardBar? = null
    private val listener: () -> Unit = { bar?.let(::update) }
    private val hasStone: Boolean
        get() = sooth.bubble?.stuck == false

    private val actions = object : KeyboardBar.Actions {
        override fun leave() {
            if (!switchToPreviousInputMethod()) methods.showInputMethodPicker()
        }

        override fun delete() = sendDownUpKeyEvents(KeyEvent.KEYCODE_DEL)

        override fun space() = sendKeyChar(' ')

        /** Sends or searches where the field asks for that, and otherwise begins a new line. */
        override fun enter() = sendKeyChar('\n')

        override fun finishSetUp() = startActivity(
            Intent(this@SoothKeyboard, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )

        override fun moved() {
            if (isInputViewShown) sooth.dock = bar
        }
    }

    override fun onCreate() {
        super.onCreate()
        sooth.addListener(listener)
    }

    override fun onDestroy() {
        sooth.removeListener(listener)
        sooth.dock = null
        super.onDestroy()
    }

    override fun onCreateInputView(): View = KeyboardBar(this, Look(this), actions).also {
        update(it)
        bar = it
    }

    private fun update(bar: KeyboardBar) {
        bar.hasStone = hasStone
        bar.keysOnLeft = sooth.settings.keysOnLeft
    }

    /** There is always room for the field above it, also when the phone is turned. */
    override fun onEvaluateFullscreenMode() = false

    override fun onWindowShown() {
        super.onWindowShown()
        sooth.dock = bar
    }

    override fun onWindowHidden() {
        sooth.dock = null
        super.onWindowHidden()
    }
}

private val Context.methods: InputMethodManager
    get() = getSystemService(InputMethodManager::class.java)

/** What Android calls it. */
fun Context.soothKeyboard(): String = ComponentName(this, SoothKeyboard::class.java).flattenToShortString()

/** Whether it is among those that someone can switch to. */
fun Context.hasSoothKeyboard(): Boolean = methods.enabledInputMethodList.any { it.id == soothKeyboard() }
