package build.seer.sooth

import android.Manifest
import android.annotation.SuppressLint
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
import android.provider.Settings.Secure
import build.seer.sooth.take.logFailure
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.WritableMap
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider
import com.facebook.react.uimanager.ViewManager
import kotlinx.coroutines.launch

/** What the app's screens may ask and do. The TypeScript side is src/NativeSooth.ts. */
class SoothModule(private val context: ReactApplicationContext) : NativeSoothSpec(context) {
    private val sooth = context.sooth
    private val listener: () -> Unit = { emitOnChange() }

    override fun initialize() {
        super.initialize()
        sooth.scope.launch { sooth.addListener(listener) }
    }

    override fun invalidate() {
        sooth.scope.launch { sooth.removeListener(listener) }
        super.invalidate()
    }

    override fun getTypedExportedConstants() = mapOf("server" to BuildConfig.SERVER)

    override fun getState(promise: Promise) = answer(promise) {
        Arguments.createMap().apply {
            val account = sooth.credentials.read()
            putString("email", account?.email)
            putBoolean("signedIn", account?.token != null)
            putBoolean("microphone", isGranted(Manifest.permission.RECORD_AUDIO))
            putBoolean("notifications", isGranted(Manifest.permission.POST_NOTIFICATIONS))
            putString("accessibility", accessibility())
            putBoolean("batteryExempt", isBatteryExempt())
            putBoolean("bubbleShown", sooth.settings.bubbleShown)
            putInt("unsentTakes", sooth.takes.unsent)
            putInt("lateTakes", sooth.takes.late)
            putMap("refusal", sooth.takes.refusal?.let { describe(Refusal.of(it)) })
            putArray("skippedSteps", Arguments.fromList(sooth.settings.skippedSteps.toList()))
        }
    }

    private fun describe(refusal: Refusal): WritableMap = Arguments.createMap().apply {
        putString("text", context.getString(refusal.text))
        putString("action", refusal.action?.let { context.getString(it.label) })
        putString("path", refusal.action?.path)
    }

    override fun getRecentTexts(promise: Promise) = answer(promise) {
        Arguments.createArray().apply {
            for (recent in sooth.recent.list()) {
                val text: WritableMap = Arguments.createMap()
                text.putString("id", recent.id)
                text.putString("text", recent.text)
                text.putDouble("createdAt", recent.createdAt.toDouble())
                pushMap(text)
            }
        }
    }

    override fun getToken(promise: Promise) = answer(promise) { sooth.credentials.signedIn?.token }

    override fun signIn(email: String, token: String, promise: Promise) = answer(promise) {
        sooth.signIn(email, token)
        null
    }

    override fun signOut(promise: Promise) = answer(promise) {
        sooth.signOut()
        null
    }

    override fun getPendingSignIn(promise: Promise) = answer(promise) { sooth.pendingSignIn }

    override fun setPendingSignIn(value: String?, promise: Promise) = answer(promise) {
        sooth.pendingSignIn = value
        null
    }

    override fun setBubbleShown(shown: Boolean) {
        sooth.scope.launch { sooth.settings.bubbleShown = shown }
    }

    override fun skipStep(step: String) {
        sooth.scope.launch { sooth.settings.skipStep(step) }
    }

    override fun copy(text: String) = copyText(context, text)

    @SuppressLint("BatteryLife")
    override fun askForBatteryExemption() {
        val ask = Intent(
            ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.fromParts("package", context.packageName, null),
        )
        context.startActivity(ask.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    private fun isGranted(permission: String) =
        context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    private fun isBatteryExempt() =
        context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName)

    private fun accessibility(): String {
        val service = ComponentName(context, BubbleService::class.java)
        val enabled = Secure.getString(context.contentResolver, Secure.ENABLED_ACCESSIBILITY_SERVICES).orEmpty()
        val isOn = enabled.split(':').any { ComponentName.unflattenFromString(it) == service }
        return when {
            !isOn -> "off"
            sooth.bubble?.stuck == true -> "stuck"
            else -> "on"
        }
    }

    /** Everything it asks belongs to the main thread. */
    private fun answer(promise: Promise, get: () -> Any?) {
        sooth.scope.launch {
            try {
                promise.resolve(get())
            } catch (error: Exception) {
                logFailure("Answering the app", error)
                promise.reject("storage", "The phone couldn't store this", error)
            }
        }
    }
}

class SoothPackage : BaseReactPackage() {
    override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
        if (name == NativeSoothSpec.NAME) SoothModule(reactContext) else null

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<in Nothing, in Nothing>> =
        listOf(StoneManager())

    override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
        mapOf(
            NativeSoothSpec.NAME to ReactModuleInfo(
                NativeSoothSpec.NAME, SoothModule::class.java.name,
                canOverrideExistingModule = false, needsEagerInit = false, isCxxModule = false, isTurboModule = true,
            ),
        )
    }
}
