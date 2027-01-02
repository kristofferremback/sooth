package build.seer.sooth

import android.content.ComponentName
import android.content.Context
import android.content.res.Configuration
import android.inputmethodservice.InputMethodService
import android.os.IBinder
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import build.seer.sooth.bubble.Bubble
import build.seer.sooth.bubble.KeyboardBar
import build.seer.sooth.bubble.Look
import build.seer.sooth.screen.Input
import build.seer.sooth.screen.input
import build.seer.sooth.screen.isForWords

/**
 * A keyboard that leaves most of the screen to the app: no letters, and the stone in it. That is the bubble's, and
 * without the accessibility service the keyboard's own.
 */
class SoothKeyboard : InputMethodService() {
    /** Not the service itself: Android has hidden methods there that may have the same names. */
    private val host = object : Host {
        override val context = this@SoothKeyboard
        override val windowType = WindowManager.LayoutParams.TYPE_APPLICATION_PANEL
        override val windowToken: IBinder?
            get() = window.window?.decorView?.windowToken
        override val floats = false
        override val input: Input?
            get() = input()

        override fun screen() = null
    }
    private val bubble: Bubble?
        get() = sooth.dictation?.takeIf { it.host === host }?.bubble
    private var bar: KeyboardBar? = null
    private val listener: () -> Unit = {
        takeStone()
        bar?.let(::update)
    }

    private val actions = object : KeyboardBar.Actions {
        override fun leave() {
            if (!switchToPreviousInputMethod()) methods.showInputMethodPicker()
        }

        override fun delete() = sendDownUpKeyEvents(KeyEvent.KEYCODE_DEL)

        override fun space() = sendKeyChar(' ')

        /** Sends or searches where the field asks for that, and otherwise begins a new line. */
        override fun enter() = sendKeyChar('\n')

        override fun moved() {
            if (isInputViewShown) sooth.dock = bar
        }
    }

    override fun onCreate() {
        super.onCreate()
        sooth.addListener(listener)
        takeStone()
    }

    override fun onDestroy() {
        sooth.removeListener(listener)
        sooth.dock = null
        sooth.takeStoneOff(host)
        super.onDestroy()
    }

    /** If nobody else has it. */
    private fun takeStone() {
        if (sooth.dictation != null) return
        sooth.putStoneOn(host)
        fieldFocused(currentInputEditorInfo)
    }

    private fun fieldFocused(field: EditorInfo?) {
        bubble?.fieldFocused(currentInputConnection != null && field?.isForWords() == true)
    }

    override fun onStartInput(attribute: EditorInfo?, restarting: Boolean) {
        super.onStartInput(attribute, restarting)
        fieldFocused(attribute)
    }

    override fun onFinishInput() {
        super.onFinishInput()
        bubble?.fieldFocused(false)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        bubble?.recreate()
    }

    override fun onCreateInputView(): View = KeyboardBar(this, Look(this), actions).also {
        update(it)
        bar = it
    }

    private fun update(bar: KeyboardBar) {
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
