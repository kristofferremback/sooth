package build.seer.sooth

import android.accessibilityservice.AccessibilityService
import android.view.accessibility.AccessibilityEvent
import java.util.concurrent.CopyOnWriteArrayList

/** Hears what TalkBack would be told to say. */
class TestListener : AccessibilityService() {
    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        if (event.packageName == packageName) said += event.text.joinToString(" ")
    }

    override fun onInterrupt() = Unit

    companion object {
        val said = CopyOnWriteArrayList<String>()
    }
}
