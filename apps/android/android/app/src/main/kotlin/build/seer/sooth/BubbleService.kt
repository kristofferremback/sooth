package build.seer.sooth

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.InputMethod
import android.content.res.Configuration
import android.graphics.Rect
import android.provider.Settings
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityWindowInfo
import android.view.inputmethod.EditorInfo
import build.seer.sooth.screen.isForWords
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The copy of the field that Android puts above the keys when a keyboard fills the whole screen. */
private const val FIELD_IN_KEYBOARD = "android:id/inputExtractEditText"

/** The bubble's way onto the screen and into text fields. Android starts it, with or without the app. */
class BubbleService : AccessibilityService() {
    var dictation: Dictation? = null
        private set
    private var search: Job? = null
    private val settingsListener: () -> Unit = { dictation?.settingsChanged() }

    /** Bound, but without the rights of the service: Android does this after a crash. Only off and on again helps. */
    val stuck: Boolean
        get() = serviceInfo == null

    override fun onServiceConnected() {
        if (dictation != null) return
        dictation = Dictation(this, sooth).also(Dictation::open)
        sooth.bubble = this
        sooth.addListener(settingsListener)
        findKeyboard()
        sooth.diagnostics.note("service_on", "")
    }

    override fun onDestroy() {
        val enabled = Settings.Secure.getString(contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
        val switchedOff = enabled?.contains(packageName) != true
        // Only the name of the state, which may have words.
        val state = dictation?.bubble?.state?.javaClass?.simpleName
        sooth.diagnostics.note("service_off", "switched off: $switchedOff, bubble: $state")
        search?.cancel()
        sooth.removeListener(settingsListener)
        if (sooth.bubble === this) sooth.bubble = null
        dictation?.close()
        dictation = null
        super.onDestroy()
    }

    override fun onCreateInputMethod(): InputMethod = object : InputMethod(this) {
        override fun onStartInput(attribute: EditorInfo, restarting: Boolean) {
            super.onStartInput(attribute, restarting)
            dictation?.bubble?.fieldFocused(currentInputConnection != null && attribute.isForWords())
        }

        override fun onFinishInput() {
            super.onFinishInput()
            dictation?.bubble?.fieldFocused(false)
        }
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        if (event.eventType == AccessibilityEvent.TYPE_WINDOWS_CHANGED) findKeyboard()
    }

    override fun onInterrupt() = Unit

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        dictation?.bubble?.recreate()
        findKeyboard()
    }

    private fun findKeyboard() {
        val keyboard = windows.find { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD }
        search?.cancel()
        search = sooth.scope.launch {
            // The keyboard has to answer this, which may take it a while.
            val top = keyboard?.let { withContext(Dispatchers.IO) { topOfKeys(it) } }
            dictation?.bubble?.keyboard(top)
        }
    }

    private fun topOfKeys(keyboard: AccessibilityWindowInfo): Int {
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        val field = if (isLandscape) {
            keyboard.root?.findAccessibilityNodeInfosByViewId(FIELD_IN_KEYBOARD)?.firstOrNull { it.isVisibleToUser }
        } else {
            null
        }
        val at = Rect()
        if (field != null) field.getBoundsInScreen(at) else keyboard.getBoundsInScreen(at)
        return if (field != null) at.bottom else at.top
    }
}
