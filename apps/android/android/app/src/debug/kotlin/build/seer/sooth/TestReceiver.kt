package build.seer.sooth

import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.view.accessibility.AccessibilityNodeInfo
import build.seer.sooth.bubble.BubbleState
import build.seer.sooth.take.RecentText
import build.seer.sooth.take.publicKeyOf
import build.seer.sooth.take.readRecoveryKey
import com.google.android.play.core.appupdate.testing.FakeAppUpdateManager
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject

private const val SECRET = "swordfish"
private const val NO_CARD = "com.android.systemui.SUPPRESS_CLIPBOARD_OVERLAY"

/** In the place of Google Play, once a test has asked for it. */
private var play: FakeAppUpdateManager? = null

/** Lets the device tests sign in and look inside. `am broadcast` prints the answer. */
class TestReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val sooth = context.sooth
        when (intent.getStringExtra("do")) {
            "sign-in" ->
                sooth.signIn(intent.getStringExtra("email").orEmpty(), intent.getStringExtra("token").orEmpty(), null)
            "sign-out" -> sooth.signOut()
            "unlock" -> {
                val key = intent.getStringExtra("key").orEmpty()
                sooth.vault.unlock(intent.getStringExtra("user").orEmpty(), publicKeyOf(readRecoveryKey(key)!!), key)
            }
            "add-recent" -> {
                val createdAt = System.currentTimeMillis() - intent.getStringExtra("ago").orEmpty().toLong()
                sooth.recent.add(RecentText("test-$createdAt", intent.getStringExtra("text").orEmpty(), createdAt))
            }
            "copy" -> {
                val clip = ClipData.newPlainText("", intent.getStringExtra("text").orEmpty())
                // Android's card about it can lie on top of what is tapped next.
                clip.description.extras = PersistableBundle().apply { putBoolean(NO_CARD, true) }
                context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
            }
            "release" -> {
                play = FakeAppUpdateManager(context).apply { setUpdateAvailable(Int.MAX_VALUE) }
                sooth.updates.manager = play!!
                sooth.updates.look()
            }
            "accept-update" -> play?.run {
                userAcceptsUpdate()
                downloadStarts()
            }
            "download-update" -> play?.downloadCompletes()
            "tree" -> return tree(sooth.bubble)
            // After the answer, or `am broadcast` would wait for it.
            "crash" -> Handler(Looper.getMainLooper()).postDelayed({ error("Said $SECRET") }, 500)
            "size" -> sooth.settings.size = Size.valueOf(intent.getStringExtra("size").orEmpty())
            "spot" -> {
                val spot = Spot(intent.getBooleanExtra("right", true), intent.getFloatExtra("height", 0.45f))
                for (landscape in listOf(true, false)) sooth.settings.rememberSpot(landscape, spot)
                sooth.bubble?.dictation?.bubble?.recreate()
            }
        }
        setResultData(describe(sooth).toString())
    }

    /** What TalkBack finds on the screen, in its order. Slow, so not on the main thread, which has to answer it. */
    private fun tree(service: BubbleService?) {
        val pending = goAsync()
        thread {
            val nodes = JSONArray()
            service?.clearCache()
            service?.windows?.sortedByDescending { it.layer }?.forEach { window ->
                window.root?.let { addNodes(it, window.title, nodes) }
            }
            pending.setResultData(nodes.toString())
            pending.finish()
        }
    }

    private fun addNodes(node: AccessibilityNodeInfo, window: CharSequence?, nodes: JSONArray) {
        if (!node.isVisibleToUser) return
        val at = Rect().also(node::getBoundsInScreen)
        val role = node.extras.getCharSequence("AccessibilityNodeInfo.roleDescription")
        nodes.put(
            JSONObject()
                .put("window", window)
                .put("role", role ?: node.className?.toString()?.substringAfterLast('.'))
                .put("text", node.text)
                .put("label", node.contentDescription)
                .put("state", node.stateDescription)
                .put("heading", node.isHeading)
                .put("checked", if (node.isCheckable) node.isChecked else null)
                .put("live", node.liveRegion != 0)
                .put("focusable", node.isScreenReaderFocusable || node.isClickable || node.isFocusable)
                .put("clickable", node.isClickable)
                .put("at", JSONArray(listOf(at.left, at.top, at.right, at.bottom))),
        )
        for (i in 0 until node.childCount) node.getChild(i)?.let { addNodes(it, window, nodes) }
    }

    private fun describe(sooth: Sooth): JSONObject {
        val service = sooth.bubble
        val bubble = service?.dictation?.bubble
        val state = bubble?.state
        val targets = bubble?.targets().orEmpty().mapValues { (_, at) -> JSONArray(listOf(at.first, at.second)) }
        return JSONObject()
            .put("state", state?.javaClass?.simpleName ?: "None")
            .put("stuck", service?.stuck ?: false)
            .put("size", sooth.settings.size.name)
            .put("settled", (state as? BubbleState.Recording)?.words?.settled)
            .put("tidied", (state as? BubbleState.Recording)?.words?.tidied?.text)
            .put("problem", (state as? BubbleState.Recording)?.problem)
            .put("notice", (state as? BubbleState.Noticing)?.notice?.text)
            .put("targets", JSONObject(targets))
            .put("signedIn", sooth.credentials.signedIn != null)
            .put("unlocked", sooth.vault.isOpen)
            .put("pendingSignIn", sooth.pendingSignIn?.let(::JSONObject))
            .put("playAsks", play?.isConfirmationDialogVisible ?: false)
            .put("updating", play?.isInstallSplashScreenVisible ?: false)
            .put("said", JSONArray(TestListener.said))
            .put("unsent", sooth.takes.unsent)
            .put("recent", JSONArray(sooth.recent.list().map { it.text }))
    }
}
