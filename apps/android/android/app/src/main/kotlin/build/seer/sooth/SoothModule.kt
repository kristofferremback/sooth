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
import android.util.Base64
import build.seer.sooth.take.FAILED
import build.seer.sooth.take.Part
import build.seer.sooth.take.RefusedException
import build.seer.sooth.take.logFailure
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider
import com.facebook.react.uimanager.ViewManager
import java.security.GeneralSecurityException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json

private val json = Json { ignoreUnknownKeys = true }

/** What the app's screens may ask and do. The TypeScript side is src/NativeSooth.ts. */
class SoothModule(private val context: ReactApplicationContext) : NativeSoothSpec(context) {
    private val sooth = context.sooth
    private val listener: () -> Unit = { emitOnChange() }

    override fun initialize() {
        super.initialize()
        sooth.scope.launch {
            sooth.addListener(listener)
            sooth.player.onChange = { (id, playing, positionMs) ->
                val playback = Arguments.createMap()
                playback.putString("id", id)
                playback.putBoolean("playing", playing)
                playback.putInt("positionMs", positionMs)
                emitOnPlayback(playback)
            }
        }
    }

    override fun invalidate() {
        sooth.scope.launch {
            sooth.removeListener(listener)
            sooth.player.onChange = {}
        }
        super.invalidate()
    }

    override fun getTypedExportedConstants() = mapOf("server" to BuildConfig.SERVER, "commit" to BuildConfig.COMMIT)

    override fun getState(promise: Promise) = answer(promise) {
        Arguments.createMap().apply {
            val account = sooth.credentials.read()
            putString("email", account?.email)
            putBoolean("signedIn", account?.token != null)
            putBoolean("unlocked", sooth.vault.isOpen)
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

    override fun changeRecentText(id: String, text: String?, promise: Promise) = answer(promise) {
        sooth.recent.change(id, text)
        null
    }

    override fun refuseToken(token: String) {
        sooth.scope.launch { sooth.refuse(token) }
    }

    override fun unlock(userId: String, publicKey: String, recoveryKey: String, promise: Promise) = start(promise) {
        withContext(Dispatchers.Default) { sooth.unlock(userId, fromBase64(publicKey), recoveryKey) }.name
    }

    override fun openPayload(id: String, payload: String, promise: Promise) = start(promise) {
        withContext(Dispatchers.Default) { sooth.vault.open(id, Part.PAYLOAD, fromBase64(payload)).decodeToString() }
    }

    override fun sealPayload(id: String, payload: String, promise: Promise) = start(promise) {
        withContext(Dispatchers.Default) {
            Base64.encodeToString(sooth.vault.seal(id, Part.PAYLOAD, payload.encodeToByteArray()), Base64.NO_WRAP)
        }
    }

    private fun pieces() = checkNotNull(sooth.vault.pieces) { "There is no key" }

    override fun pieceId(name: String, promise: Promise) = start(promise) {
        withContext(Dispatchers.Default) { pieces().idOf(name) }
    }

    override fun openPiece(id: String, version: Double, sealed: String, promise: Promise) = start(promise) {
        withContext(Dispatchers.Default) { pieces().open(id, version.toInt(), sealed) }
    }

    override fun sealPiece(id: String, version: Double, text: String, promise: Promise) = start(promise) {
        withContext(Dispatchers.Default) { pieces().seal(id, version.toInt(), text) }
    }

    private fun fromBase64(text: String) = Base64.decode(text, Base64.DEFAULT)

    override fun play(id: String, promise: Promise) = start(promise) {
        sooth.play(id)
        null
    }

    override fun pause() {
        sooth.scope.launch { sooth.stopPlaying() }
    }

    override fun seek(positionMs: Double) {
        sooth.scope.launch { sooth.player.seek(positionMs.toInt()) }
    }

    override fun runAgain(id: String, takeContext: String, settings: String, promise: Promise) = start(promise) {
        val result = sooth.runAgain(id, json.decodeFromString(takeContext), json.decodeFromString(settings))
        Arguments.createMap().apply {
            putString("text", result.text)
            putString("raw", result.raw)
            putString("cleanup", result.cleanup)
        }
    }

    override fun stopRunningAgain() {
        sooth.scope.launch { sooth.stopRunningAgain() }
    }

    override fun retryHeld() {
        sooth.scope.launch { sooth.takes.retryHeld() }
    }

    override fun getToken(promise: Promise) = answer(promise) { sooth.credentials.signedIn?.token }

    override fun signIn(email: String, token: String, linked: ReadableMap?, promise: Promise) = answer(promise) {
        val account = linked?.run {
            val bytes = { name: String -> fromBase64(getString(name)!!) }
            LinkedAccount(getString("userId")!!, bytes("publicKey"), bytes("sealedKey"))
        }
        sooth.signIn(email, token, account)
        null
    }

    override fun signOut(promise: Promise) = answer(promise) {
        sooth.signOut()
        null
    }

    override fun getPendingSignIn(promise: Promise) = answer(promise) { sooth.pendingSignIn }

    override fun makeLinkKey(promise: Promise) = answer(promise) {
        Base64.encodeToString(sooth.linkKey.make(), Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
    }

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

    /** The code of a rejection says what went wrong: src/server.ts makes words of it. */
    private fun start(promise: Promise, get: suspend () -> Any?) {
        sooth.scope.launch {
            try {
                promise.resolve(get())
            } catch (error: CancellationException) {
                promise.reject("stopped", "Stopped", error)
            } catch (error: RefusedException) {
                promise.reject(error.problem, "It was refused", error)
            } catch (error: GeneralSecurityException) {
                logFailure("Opening a recording", error)
                promise.reject("damaged", "It can't be opened", error)
            } catch (error: Exception) {
                logFailure("Working for the app", error)
                promise.reject(FAILED, "It didn't work", error)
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
