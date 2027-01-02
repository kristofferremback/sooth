package build.seer.sooth

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import build.seer.sooth.bubble.Dock
import build.seer.sooth.take.AccountSettings
import build.seer.sooth.take.Change
import build.seer.sooth.take.Credentials
import build.seer.sooth.take.LinkKey
import build.seer.sooth.take.RecentText
import build.seer.sooth.take.RecentTexts
import build.seer.sooth.take.RefusedException
import build.seer.sooth.take.Sealer
import build.seer.sooth.take.Seen
import build.seer.sooth.take.Server
import build.seer.sooth.take.TakeContext
import build.seer.sooth.take.TakeEvent
import build.seer.sooth.take.TakeFile
import build.seer.sooth.take.TakeList
import build.seer.sooth.take.TakeSettings
import build.seer.sooth.take.UNAUTHORIZED
import build.seer.sooth.take.Vault
import build.seer.sooth.take.Wishes
import build.seer.sooth.take.answer
import build.seer.sooth.take.fetchAudio
import build.seer.sooth.take.fillInToRead
import build.seer.sooth.take.keepFailure
import build.seer.sooth.take.logFailure
import build.seer.sooth.take.runAgain
import build.seer.sooth.take.trusting
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import java.io.File
import java.io.IOException
import java.security.KeyStore
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request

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
    val vault = Vault(File(context.filesDir, "key"), sealer)
    private val accountSettings = AccountSettings(File(context.filesDir, "settings"), sealer, vault)
    val showsWords = accountSettings.showsWords
    val recent = RecentTexts(File(context.filesDir, "recent"), sealer, ::changed)
    val seen = Seen(File(context.filesDir, "seen"), sealer, credentials)
    val settings = Settings(context, ::changed)
    private val http = OkHttpClient()
    val diagnostics = Diagnostics.of(context, http, credentials, scope)
    val takes = TakeList(
        File(context.filesDir, "takes"), sealer, http, BuildConfig.SERVER, credentials, recent,
        accountSettings, scope, { settings.pasteCopied },
        onChange = ::changed,
    ) { notifyReady(context, it) }

    val updates = Updates(AppUpdateManagerFactory.create(context), ::changed)

    private val again = OneAtATime()

    /** Audio of recordings that run again, as in [takes]. An earlier process may have left some. */
    private val againDir = File(context.cacheDir, "again")

    /** A sign-in that waits for the browser. The app may be killed meanwhile. */
    val linkKey = LinkKey(File(context.filesDir, "link-key"), sealer)
    private val pendingSignInFile = File(context.filesDir, "pending-sign-in")
    var pendingSignIn: String?
        get() = sealer.read(pendingSignInFile)?.decodeToString()
        set(value) {
            if (value == null) {
                pendingSignInFile.delete()
                linkKey.clear()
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

    /** There while the stone has something to lie on. */
    var dictation: Dictation? = null
        private set

    /** Set while the Sooth keyboard is open. */
    var dock: Dock? = null
        set(value) {
            field = value
            dictation?.dockChanged()
        }

    /** There is one stone, so it goes from wherever it was. What was being said there is still turned into text. */
    fun putStoneOn(host: Host) {
        dictation?.close()
        dictation = Dictation(host, this).also(Dictation::open)
        changed()
    }

    fun takeStoneOff(host: Host) {
        val gone = dictation?.takeIf { it.host === host } ?: return
        dictation = null
        gone.close()
        changed()
    }

    fun start() {
        diagnostics.start(context)
        keepFailure = { diagnostics.note("failure", it) }
        createNotificationChannels(context)
        againDir.deleteRecursively()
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

    /** `linked` is what the browser that allowed it handed over, if it did. */
    fun signIn(email: String, token: String, linked: LinkedAccount?) {
        val isOther = credentials.account?.email != email
        if (isOther) forgetRecordings()
        credentials.signIn(email, token)
        if (isOther) seen.clear()
        // Without a key that fits, the app asks for it.
        linked?.run { linkKey.open(sealedKey)?.let { vault.unlock(userId, publicKey, it) } }
        pendingSignIn = null
        takes.signedIn()
        diagnostics.send()
        changed()
    }

    /** Takes everything of the account off the phone, also what was never sent. */
    fun signOut() {
        dictation?.stopForSignOut()
        takes.clear()
        forgetRecordings()
        credentials.clear()
        seen.clear()
        cancelNotifications(context)
        changed()
    }

    private fun forgetRecordings() {
        again.stop()
        vault.clear()
        accountSettings.clear()
        recent.clear()
    }

    /** The texts in [recent] as someone reads them. */
    fun recentToRead(): List<RecentText> {
        val snippets = accountSettings.known().snippets
        return recent.list().map { it.copy(text = fillInToRead(it.text, snippets)) }
    }

    /** Asks a gateway for one of the app's screens. The status and the body, or null when it can't be reached. */
    suspend fun askGateway(certificate: String?, request: Request): Pair<Int, ByteArray>? = try {
        trusting(http, certificate).newCall(request).answer()
    } catch (error: IOException) {
        logFailure("Asking a gateway", error)
        null
    }

    /** What the models make of a recording now. Nothing is saved. */
    suspend fun runAgain(
        id: String,
        context: TakeContext,
        settings: TakeSettings,
        phrases: List<String>,
    ): TakeEvent.Result = again.run {
        ask { server ->
            val opus = fetchAudio(server, vault, id)
            val file = TakeFile.create(againDir, sealer)
            File(againDir, file.id).mkdirs()
            val wishes = Wishes(settings, phrases, accountSettings.latest(server, certain = true).own)
            runAgain(server, file, context, wishes) { added ->
                decodeOpus(opus) { pcm ->
                    file.append(pcm, pcm.size)
                    added()
                }
            }
        }
    }

    /** Whether there is anywhere to keep what is learned, and it is all right for a model to see it. Reads files. */
    val canLearn: Boolean
        get() = accountSettings.canLearn

    /** The word in it that no machine could know, which is among the account's words now, and what takes it back. */
    suspend fun learn(change: Change): Pair<String, suspend () -> Unit>? = ask { server ->
        accountSettings.learn(server, change)?.let { (word, forget) -> word to suspend { ask(forget) } }
    }

    fun stopRunningAgain() = again.stop()

    private suspend fun <Answer> ask(question: suspend (Server) -> Answer): Answer {
        val token = credentials.signedIn?.token ?: throw RefusedException(UNAUTHORIZED)
        return try {
            question(Server(http, BuildConfig.SERVER, token))
        } catch (error: RefusedException) {
            if (error.problem.code == UNAUTHORIZED) refuse(token)
            throw error
        }
    }

    /** The server no longer takes it. */
    fun refuse(token: String) {
        credentials.reject(token)
        changed()
    }

    fun unlock(userId: String, publicKey: ByteArray, recoveryKey: String): Vault.Answer =
        vault.unlock(userId, publicKey, recoveryKey).also {
            retryHeld()
            changed()
        }

    /** The person may have solved what kept a take from being sent, like with another model. */
    fun retryHeld() {
        scope.launch { takes.retryHeld() }
        refreshSettings()
    }

    /** So that the bubble knows before the next take whether it will have words. */
    fun refreshSettings() {
        val token = credentials.signedIn?.token ?: return
        scope.launch { accountSettings.latest(Server(http, BuildConfig.SERVER, token)) }
    }

    /** Called on the main thread after anything that the app's screens show may have changed. */
    fun addListener(listener: () -> Unit) {
        listeners += listener
    }

    fun removeListener(listener: () -> Unit) {
        listeners -= listener
    }

    fun changed() {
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

class LinkedAccount(val userId: String, val publicKey: ByteArray, val sealedKey: ByteArray)

/** Something that people wait for. Asking for the next one stops the one before. On the main thread. */
private class OneAtATime {
    private var job: Job? = null

    suspend fun <Answer> run(work: suspend () -> Answer): Answer {
        stop()
        job = currentCoroutineContext().job
        return work()
    }

    fun stop() {
        job?.cancel()
    }
}

val Context.sooth: Sooth
    get() = (applicationContext as SoothApplication).sooth
