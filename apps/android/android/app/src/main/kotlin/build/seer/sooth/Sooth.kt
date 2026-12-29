package build.seer.sooth

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import build.seer.sooth.take.Credentials
import build.seer.sooth.take.RecentTexts
import build.seer.sooth.take.Sealer
import build.seer.sooth.take.TakeList
import build.seer.sooth.take.keepFailure
import build.seer.sooth.take.logFailure
import java.io.File
import java.security.KeyStore
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient

private const val KEYSTORE = "AndroidKeyStore"
private const val KEY_NAME = "sooth"

/** What the bubble and the app share. Lives as long as the process, and is used on the main thread. */
class Sooth(private val context: Context) {
    val scope = CoroutineScope(
        SupervisorJob() + Dispatchers.Main.immediate +
            CoroutineExceptionHandler { _, error -> logFailure("Something in the background", error) },
    )
    private val sealer = Sealer(::keystoreKey)
    private val listeners = mutableSetOf<() -> Unit>()
    val credentials = Credentials(File(context.filesDir, "account"), sealer)
    val recent = RecentTexts(File(context.filesDir, "recent"), sealer, ::changed)
    val settings = Settings(context, ::changed)
    private val http = OkHttpClient()
    val diagnostics = Diagnostics.of(context, http, credentials, scope)
    val takes = TakeList(
        File(context.filesDir, "takes"), sealer, http, BuildConfig.SERVER, credentials, recent, scope,
        onChange = ::changed,
    ) { notifyReady(context, it) }

    /** A sign-in that waits for the browser. The app may be killed meanwhile. */
    private val pendingSignInFile = File(context.filesDir, "pending-sign-in")
    var pendingSignIn: String?
        get() = sealer.read(pendingSignInFile)?.decodeToString()
        set(value) {
            if (value == null) {
                pendingSignInFile.delete()
            } else {
                sealer.write(pendingSignInFile, value.encodeToByteArray())
            }
        }

    /** Set while the accessibility service runs. */
    var bubble: BubbleService? = null
        set(value) {
            field = value
            changed()
        }

    fun start() {
        diagnostics.start(context)
        keepFailure = { diagnostics.note("failure", it) }
        createNotificationChannels(context)
        takes.load()
        context.getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(
            object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    scope.launch { takes.networkIsBack() }
                    diagnostics.send()
                }
            },
        )
    }

    fun signIn(email: String, token: String) {
        if (credentials.account?.email != email) recent.clear()
        credentials.signIn(email, token)
        pendingSignIn = null
        takes.retryHeld()
        diagnostics.send()
        changed()
    }

    /** Takes everything of the account off the phone, also what was never sent. */
    fun signOut() {
        bubble?.dictation?.stopForSignOut()
        takes.clear()
        credentials.clear()
        recent.clear()
        cancelNotifications(context)
        changed()
    }

    /** Called on the main thread after anything that the app's screens show may have changed. */
    fun addListener(listener: () -> Unit) {
        listeners += listener
    }

    fun removeListener(listener: () -> Unit) {
        listeners -= listener
    }

    private fun changed() {
        scope.launch(Dispatchers.Main) { listeners.toList().forEach { it() } }
    }

    private fun keystoreKey(): SecretKey {
        val keystore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (keystore.getKey(KEY_NAME, null) as SecretKey?)?.let { return it }
        val purposes = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        val spec = KeyGenParameterSpec.Builder(KEY_NAME, purposes)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).apply { init(spec) }.generateKey()
    }
}

val Context.sooth: Sooth
    get() = (applicationContext as SoothApplication).sooth
