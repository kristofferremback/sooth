package build.seer.sooth

import android.Manifest
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS
import android.provider.Settings.ACTION_INPUT_METHOD_SETTINGS
import android.provider.Settings.Secure
import android.util.Base64
import build.seer.sooth.bubble.BubbleState
import build.seer.sooth.take.FAILED
import build.seer.sooth.take.Part
import build.seer.sooth.take.RefusedException
import build.seer.sooth.take.logFailure
import build.seer.sooth.take.segments
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableArray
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
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

private val json = Json { ignoreUnknownKeys = true }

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

    override fun getTypedExportedConstants() =
        mapOf("server" to BuildConfig.SERVER, "commit" to BuildConfig.COMMIT, "version" to BuildConfig.VERSION_NAME)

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
            putBoolean("keyboard", context.hasSoothKeyboard())
            putBoolean("keysOnLeft", sooth.settings.keysOnLeft)
            putBoolean("readScreen", sooth.settings.readScreen)
            putBoolean("learns", sooth.settings.learns)
            putBoolean("pasteCopied", sooth.settings.pasteCopied)
            putInt("unsentTakes", sooth.takes.unsent)
            putInt("lateTakes", sooth.takes.late)
            putMap("refusal", sooth.takes.refusal?.let { describe(Refusal.of(it)) })
            putString("update", sooth.updates.step.name)
            putArray("skippedSteps", Arguments.fromList(sooth.settings.skippedSteps.toList()))
        }
    }

    private fun describe(refusal: Refusal): WritableMap = Arguments.createMap().apply {
        putString("text", refusal.text(context))
        putString("action", refusal.action?.let { context.getString(it.label) })
        putString("path", refusal.action?.path)
    }

    override fun getRecentTexts(promise: Promise) = answer(promise) {
        Arguments.createArray().apply {
            for (recent in sooth.recentToRead()) {
                val text: WritableMap = Arguments.createMap()
                text.putString("id", recent.id)
                text.putString("text", recent.text)
                text.putDouble("createdAt", recent.createdAt.toDouble())
                recent.durationMs?.let { text.putDouble("durationMs", it.toDouble()) } ?: text.putNull("durationMs")
                text.putString("raw", recent.raw)
                text.putString("cleanup", recent.cleanup)
                pushMap(text)
            }
        }
    }

    override fun changeRecentText(id: String, text: String?, promise: Promise) = answer(promise) {
        sooth.recent.change(id, text)
        null
    }

    override fun getSeen(promise: Promise) = start(promise) { withContext(Dispatchers.IO) { sooth.seen.read() } }

    override fun setSeen(token: String, seen: String, promise: Promise) = start(promise) {
        withContext(Dispatchers.IO) { sooth.seen.write(token, seen) }
        null
    }

    override fun segmentsOf(text: String): WritableArray = Arguments.fromList(segments(text))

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

    override fun runAgain(
        id: String,
        takeContext: String,
        settings: String,
        phrases: ReadableArray,
        promise: Promise,
    ) = start(promise) {
        val result = sooth.runAgain(
            id, json.decodeFromString(takeContext), json.decodeFromString(settings),
            phrases.toArrayList().map { it as String },
        )
        Arguments.createMap().apply {
            putString("text", result.text)
            putString("raw", result.raw)
            putString("cleanup", result.cleanup)
            putBoolean("own", result.own)
        }
    }

    override fun askGateway(
        certificate: String?,
        method: String,
        url: String,
        authorization: String,
        body: String?,
        promise: Promise,
    ) = start(promise) {
        val request = Request.Builder().url(url).header("authorization", authorization)
            .method(method, body?.toRequestBody("application/json".toMediaType())).build()
        sooth.askGateway(certificate, request)?.let { (status, answer) ->
            Arguments.createMap().apply {
                putInt("status", status)
                putString("body", answer.decodeToString())
            }
        }
    }

    override fun stopRunningAgain() {
        sooth.scope.launch { sooth.stopRunningAgain() }
    }

    override fun retryHeld() {
        sooth.retryHeld()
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

    /** The service may, as the keyboard is Sooth's own. Without it only the person can. */
    override fun setKeyboard(on: Boolean) {
        sooth.scope.launch {
            val service = sooth.bubble?.takeUnless { it.stuck }
            if (service == null) {
                val intent = Intent(ACTION_INPUT_METHOD_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(intent)
            } else {
                service.softKeyboardController.setInputMethodEnabled(context.soothKeyboard(), on)
                sooth.changed()
            }
        }
    }

    override fun setKeysOnLeft(on: Boolean) {
        sooth.scope.launch { sooth.settings.keysOnLeft = on }
    }

    override fun setReadScreen(on: Boolean) {
        sooth.scope.launch { sooth.settings.readScreen = on }
    }

    override fun setLearns(on: Boolean) {
        sooth.scope.launch { sooth.settings.learns = on }
    }

    override fun setPasteCopied(on: Boolean) {
        sooth.scope.launch { sooth.settings.pasteCopied = on }
    }

    override fun skipStep(step: String) {
        sooth.scope.launch { sooth.settings.skipStep(step) }
    }

    /** Android has no public way to the page of one service, but most phones scroll to it in the list and light it up. */
    override fun openAccessibility() {
        val key = ":settings:fragment_args_key"
        val name = bubbleService.flattenToString()
        val intent = Intent(ACTION_ACCESSIBILITY_SETTINGS)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra(key, name)
            .putExtra(":settings:show_fragment_args", Bundle().apply { putString(key, name) })
        context.startActivity(intent)
    }

    override fun startUpdate() {
        sooth.scope.launch { context.currentActivity?.let(sooth.updates::start) }
    }

    override fun finishUpdate(promise: Promise) = answer(promise) {
        val state = sooth.bubble?.dictation?.bubble?.state
        val isBusy = state is BubbleState.Recording || state is BubbleState.Waiting
        if (!isBusy) sooth.updates.finish()
        !isBusy
    }

    override fun copy(text: String) = copyText(context, text)

    override fun getFlightMoment(flight: Double): Double {
        val (id, moment) = Stage.shown
        return if (id == flight.toInt()) moment.toDouble() else 0.0
    }

    private fun isGranted(permission: String) =
        context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    private fun isBatteryExempt() =
        context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName)

    private val bubbleService = ComponentName(context, BubbleService::class.java)

    private fun accessibility(): String {
        val enabled = Secure.getString(context.contentResolver, Secure.ENABLED_ACCESSIBILITY_SERVICES).orEmpty()
        val isOn = enabled.split(':').any { ComponentName.unflattenFromString(it) == bubbleService }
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
                val about = Arguments.createMap().apply { putString("gateway", error.problem.gateway) }
                promise.reject(error.problem.code, "It was refused", error, about)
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
        listOf(StoneManager(), StageManager(), CellManager())

    override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
        mapOf(
            NativeSoothSpec.NAME to ReactModuleInfo(
                NativeSoothSpec.NAME, SoothModule::class.java.name,
                canOverrideExistingModule = false, needsEagerInit = false, isCxxModule = false, isTurboModule = true,
            ),
        )
    }
}
