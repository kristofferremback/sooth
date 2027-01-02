package build.seer.sooth

import android.content.Context
import android.os.IBinder
import android.view.accessibility.AccessibilityNodeInfo
import build.seer.sooth.screen.Input

/** What the stone lies on and types through: the accessibility service, or without that the Sooth keyboard itself. */
interface Host {
    val context: Context

    /** Of the windows that it may open. */
    val windowType: Int

    /** The window that they belong to. Null when they stand on their own. */
    val windowToken: IBinder?

    /** Whether the stone can be beside other keyboards, and Sooth see what happens there. */
    val floats: Boolean

    /** The field with the focus, if there is one. */
    val input: Input?

    /** What the app in front shows, if this can see it. Blocks, so not for the main thread. */
    fun screen(): AccessibilityNodeInfo?
}
