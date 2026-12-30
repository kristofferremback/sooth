package build.seer.sooth.screen

import android.accessibilityservice.AccessibilityService
import android.content.pm.PackageManager
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import build.seer.sooth.take.CONTEXT_APP_MAX
import build.seer.sooth.take.CONTEXT_SELECTED_MAX
import build.seer.sooth.take.CONTEXT_TEXT_MAX
import build.seer.sooth.take.TakeContext

/** Pages can have many thousands of nodes. What was found by then is better than nothing. */
private const val LOOK_FOR_MS = 250L

/** Reads the names on the screen and the text around the cursor. Blocks, so not for the main thread. */
class ScreenReader(private val service: AccessibilityService) {
    fun read(): TakeContext {
        val until = SystemClock.uptimeMillis() + LOOK_FOR_MS
        val input = service.inputMethod
        val connection = input?.currentInputConnection
        val field = if (connection != null && input.currentInputEditorInfo.isReadable()) {
            connection.getSurroundingText(CONTEXT_TEXT_MAX, CONTEXT_TEXT_MAX, 0)
        } else {
            null
        }
        val before = field?.before().orEmpty().takeLast(CONTEXT_TEXT_MAX)
        val after = field?.after().orEmpty().take(CONTEXT_TEXT_MAX)
        val selected = field?.selected().orEmpty().takeIf { it.length <= CONTEXT_SELECTED_MAX }.orEmpty()
        // Android may otherwise answer with what was on the screen the last time someone looked.
        service.clearCache()
        val root = service.rootInActiveWindow
        val shown = if (root == null) emptySequence() else textsOnScreen(root, until)
        val terms = findTerms(sequenceOf(before, selected, after) + shown)
        return TakeContext(terms, before, after, appName(root), selected)
    }

    /**
     * Leaves out everything that can be typed in: the field in use is read over its input connection, and a web page's
     * password field may not say yet that it is one.
     */
    private fun textsOnScreen(root: AccessibilityNodeInfo, until: Long) = sequence {
        val nodes = ArrayDeque(listOf(root))
        while (nodes.isNotEmpty() && SystemClock.uptimeMillis() < until) {
            val node = nodes.removeFirst()
            if (node.isPassword || node.isEditable || !node.isVisibleToUser) continue
            val text = node.text ?: node.contentDescription
            if (text != null) yield(text.toString())
            for (i in node.childCount - 1 downTo 0) node.getChild(i)?.let(nodes::addFirst)
        }
    }

    private fun appName(root: AccessibilityNodeInfo?): String {
        val packageName = root?.packageName?.toString() ?: return ""
        val packages = service.packageManager
        return try {
            packages.getApplicationLabel(packages.getApplicationInfo(packageName, 0)).toString().take(CONTEXT_APP_MAX)
        } catch (_: PackageManager.NameNotFoundException) {
            ""
        }
    }
}
