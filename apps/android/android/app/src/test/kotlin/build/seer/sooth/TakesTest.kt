package build.seer.sooth

import build.seer.sooth.take.AccountSettings
import build.seer.sooth.take.Change
import build.seer.sooth.take.Credentials
import build.seer.sooth.take.Mishearing
import build.seer.sooth.take.Problem
import build.seer.sooth.take.RecentText
import build.seer.sooth.take.RecentTexts
import build.seer.sooth.take.Sealer
import build.seer.sooth.take.Server
import build.seer.sooth.take.TakeContext
import build.seer.sooth.take.TakeFile
import build.seer.sooth.take.TakeFront
import build.seer.sooth.take.TakeList
import build.seer.sooth.take.TakeStart
import build.seer.sooth.take.Tidied
import build.seer.sooth.take.Vault
import build.seer.sooth.take.Words
import build.seer.sooth.take.fillIn
import java.io.File
import java.io.IOException
import java.security.ProviderException
import java.util.concurrent.CopyOnWriteArrayList
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.DelicateCoroutinesApi
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.newSingleThreadContext
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val GIVE_UP_MS = 400L
private const val SILENCE_MS = 400L

/** The take list with its files and its client, against the real server. Only the bubble is a stand-in. */
@OptIn(ExperimentalCoroutinesApi::class, DelicateCoroutinesApi::class)
class TakesTest {
    @get:Rule
    val folder = TemporaryFolder()
    private val key = FlakyKey(KeyGenerator.getInstance("AES").apply { init(256) }.generateKey())
    /** While the server answers everything but this. */
    @Volatile
    private var withoutSettings = false
    private val http = OkHttpClient.Builder().addInterceptor { chain ->
        if (withoutSettings && chain.request().url.encodedPath == "/api/pieces") throw IOException("timeout")
        chain.proceed(chain.request())
    }.build()
    private val backends = mutableListOf<Backend>()
    private lateinit var backend: Backend
    private lateinit var phone: Phone

    @Before
    fun setUp() {
        backend = Backend().also { backends += it }
        phone = Phone()
        phone.credentials.signIn(backend.email, backend.token)
        phone.vault.unlock(backend.userId, backend.publicKey, backend.recoveryKey)
    }

    @After
    fun tearDown() {
        phone.kill()
        backends.forEach(Backend::close)
        http.dispatcher.executorService.shutdown()
    }

    /** One process of the app. Another one after [kill] finds the same files. */
    private inner class Phone(giveUpMs: Long = GIVE_UP_MS) : TakeFront {
        private val main = newSingleThreadContext("main")
        private val scope = CoroutineScope(main + Job())
        private val dir = folder.root
        private val sealer = Sealer { key }
        val credentials = Credentials(File(dir, "account"), sealer)
        val recent = RecentTexts(File(dir, "recent"), sealer)
        val vault = Vault(File(dir, "key"), sealer)
        val settings = AccountSettings(File(dir, "settings"), sealer, vault)
        val list = TakeList(
            File(dir, "takes"), sealer, http, backend.origin, credentials, recent, settings, scope,
            giveUpMs = giveUpMs, silenceMs = SILENCE_MS,
        ) { notified += it.text }
        val lives = CopyOnWriteArrayList<Pair<String, String>>()
        val tidied = CopyOnWriteArrayList<Tidied>()
        val typed = CopyOnWriteArrayList<String>()
        val replaces = CopyOnWriteArrayList<String?>()
        val notified = CopyOnWriteArrayList<String>()
        val happened = CopyOnWriteArrayList<String>()
        val troubles = CopyOnWriteArrayList<String?>()

        fun <T> on(block: suspend TakeList.() -> T): T = runBlocking { withContext(main) { list.block() } }

        fun kill() {
            scope.cancel()
            main.close()
        }

        fun start(context: TakeContext = TakeContext()): Spoken = on {
            showOn(this@Phone)
            val account = checkNotNull(credentials.signedIn)
            val (file, start) = begin(account)
            file.create(start)
            connect(file.id, context)
            Spoken(this@Phone, file)
        }

        fun files() = File(dir, "takes").list().orEmpty().toList()

        override fun live(id: String, words: Words) {
            lives += words.settled to words.partial
            words.tidied?.let { tidied += it }
        }

        override fun trouble(id: String, problem: Problem?) {
            troubles += problem?.describe()
        }

        override suspend fun deliver(text: RecentText, replaces: String?, filledIn: Boolean) {
            typed += text.text
            this.replaces += replaces
        }

        override fun empty() {
            happened += "empty"
        }

        override fun late(problem: Problem?) {
            happened += "late: ${problem?.describe()}"
        }

        override fun refused(id: String, problem: Problem) {
            happened += problem.describe()
        }

        override fun changed() = Unit
    }

    private fun Problem.describe() = listOfNotNull(gateway, code).joinToString(" ")

    /** Like the Keystore on a bad moment. */
    private class FlakyKey(private val real: SecretKey) : SecretKey {
        enum class Failure { CHECKED, PROVIDER }

        @Volatile
        var failure: Failure? = null

        override fun getAlgorithm(): String = real.algorithm

        override fun getFormat(): String = real.format

        override fun getEncoded(): ByteArray? = when (failure) {
            // The cipher makes an InvalidKeyException of it.
            Failure.CHECKED -> null
            Failure.PROVIDER -> throw ProviderException("busy")
            null -> real.encoded
        }
    }

    private class Spoken(private val phone: Phone, val file: TakeFile) {
        fun say(audio: ByteArray) {
            for (at in audio.indices step 3_200) file.append(audio.copyOfRange(at, at + 3_200), 3_200)
            phone.on { audioAdded(file.id) }
        }

        fun finish() = phone.on { finish(file.id) }

        fun cancel() = phone.on { cancel(file.id) }
    }

    private fun until(what: String, check: () -> Boolean) = runBlocking {
        val met = withTimeoutOrNull(30_000.milliseconds) {
            while (!check()) delay(10)
            true
        }
        val seen = listOf(phone.happened, phone.troubles, phone.typed, phone.notified)
        assertTrue("Timed out waiting for $what: $seen", met == true)
    }

    private fun expectAllSaved(vararg raws: String) {
        until("saved") { phone.files().isEmpty() }
        assertEquals(raws.toSet(), backend.recordings().map { it.raw }.toSet())
        assertEquals(raws.size, backend.recordings().size)
    }

    @Test
    fun `should show live words, type the text and forget the take when all goes well`() {
        val context = TakeContext(listOf("getUserById"), "before", "after", "Notes", "selected")
        val take = phone.start(context)
        take.say(speak(1, 2) + PAUSE + speak(3))
        until("live words") { said(1, 2) to said(3) in phone.lives }
        take.finish()
        until("text") { phone.typed == listOf(written(1, 2, 3)) }
        expectAllSaved(said(1, 2, 3))
        val saved = backend.recordings().single().context
        assertEquals(Backend.Context(context.terms, context.before, context.after, context.app, context.selected), saved)
        assertEquals(listOf(written(1, 2, 3)), phone.recent.list().map { it.text })
        assertEquals(listOf<String?>("selected"), phone.replaces)
    }

    @Test
    fun `should take back what the TV said once the user is heard`() {
        backend.tell("only-my-voice")
        runBlocking { phone.settings.latest(Server(http, backend.origin, backend.token)) }
        val take = phone.start()
        take.say(speak(1_000, 1_000, 1_000) + PAUSE)
        until("the TV's words") { phone.tidied.lastOrNull()?.text == "TV1 TV2 TV3" }
        take.say(speak(8_000, 8_000, 8_000) + PAUSE)
        until("only the user's words") { phone.tidied.last().text == "MINE4 MINE5 MINE6" }
        assertEquals("mine4 mine5 mine6" to "", phone.lives.last())
        take.finish()
        until("text") { phone.typed == listOf("MINE4 MINE5 MINE6") }
        expectAllSaved("mine4 mine5 mine6")
    }

    @Test
    fun `should write a snippet's text for its phrase, and keep the text itself out of what it stores`() {
        backend.tell("snippet")
        val take = phone.start()
        take.say(speak(1, 2))
        take.finish()
        until("text") { phone.typed == listOf("zebra1 Ada") }
        expectAllSaved(said(1, 2))
        assertEquals("zebra1 ⟦zebra2⟧", backend.recordings().single().text)
        assertEquals(listOf("zebra1 ⟦zebra2⟧"), phone.recent.list().map { it.text })
        assertEquals("zebra1 Ada", fillIn("zebra1 ⟦zebra2⟧", phone.settings.known().snippets))
    }

    @Test
    fun `should learn a word for all devices, and forget it again`() {
        val server = Server(http, backend.origin, backend.token)
        fun learn(heard: String) = runBlocking {
            checkNotNull(phone.settings.learn(server, Change(heard, "Åsa", "Call Åsa.")))
        }
        assertNull(runBlocking { phone.settings.learn(server, Change("sound", "stone", "Move the stone.")) })
        backend.tell("lesson")
        val (word, forget) = learn("Osa")
        assertEquals("Åsa", word)
        val (_, forgetSecond) = learn("Oosa")
        val both = listOf(Mishearing("Åsa", "Oosa"), Mishearing("Åsa", "Osa"))
        assertEquals(both, backend.mishearings())
        assertEquals(both, runBlocking { phone.settings.latest(server) }.settings.mishearings)
        runBlocking { forgetSecond(server) }
        assertEquals(both.drop(1), backend.mishearings())
        runBlocking { forget(server) }
        assertEquals(listOf("Threa"), runBlocking { phone.settings.latest(server) }.settings.words)
    }

    @Test
    fun `should learn a language from some takes, and none once someone chose theirs`() {
        val server = Server(http, backend.origin, backend.token)
        fun hear(vararg codes: String) = runBlocking { phone.settings.hearLanguages(server, codes.toList()) }
        fun languages() = runBlocking { phone.settings.latest(server) }.settings.run { languages to onlyLanguages }
        hear("sv")
        hear("sv", "nn")
        assertEquals(emptyList<String>() to false, languages())
        repeat(2) { hear("sv") }
        assertEquals(listOf("sv") to false, languages())
        backend.tell("speaks-english")
        assertEquals(setOf("sv", "en") to true, languages().let { (codes, only) -> codes?.toSet() to only })
        repeat(3) { hear("nn") }
        assertEquals(2, languages().first?.size)
    }

    @Test
    fun `should go on where it was when the connection is cut mid-take`() {
        val take = phone.start()
        take.say(speak(1, 2, 3) + PAUSE)
        val tidied = Tidied(written(1, 2, 3), said(1, 2, 3).length)
        until("tidied words") { phone.tidied.lastOrNull() == tidied }
        backend.tell("refuse")
        backend.tell("cut")
        until("a lost connection") { "unreachable" in phone.troubles }
        take.say(speak(4, 5))
        backend.tell("accept")
        take.finish()
        until("text") { phone.typed == listOf(written(1, 2, 3, 4, 5)) }
        expectAllSaved(said(1, 2, 3, 4, 5))
        assertEquals("the server never lost the take", 1, backend.status().sessions)
    }

    @Test
    fun `should send everything again when the server restarted`() {
        val take = phone.start()
        take.say(speak(1, 2, 3) + PAUSE)
        until("words") { said(1, 2, 3) to "" in phone.lives }
        backend.tell("restart")
        take.say(speak(4))
        take.finish()
        until("text") { phone.typed == listOf(written(1, 2, 3, 4)) }
        expectAllSaved(said(1, 2, 3, 4))
    }

    @Test
    fun `should connect again when the server goes silent`() {
        val take = phone.start()
        take.say(speak(1, 2, 3) + PAUSE)
        until("words") { said(1, 2, 3) to "" in phone.lives }
        Thread.sleep(2 * SILENCE_MS)
        assertEquals("a server that has nothing to say is there", setOf(null), phone.troubles.toSet())
        backend.tell("freeze")
        take.say(speak(4, 5))
        until("a lost connection") { "unreachable" in phone.troubles }
        backend.tell("thaw")
        take.finish()
        until("text") { phone.typed.isNotEmpty() || phone.notified.isNotEmpty() }
        assertEquals(listOf(written(1, 2, 3, 4, 5)), phone.typed + phone.notified)
        expectAllSaved(said(1, 2, 3, 4, 5))
    }

    @Test
    fun `should leave nothing anywhere when a take is cancelled`() {
        val take = phone.start()
        take.say(speak(1, 2) + PAUSE)
        until("words") { said(1, 2) to "" in phone.lives }
        take.cancel()
        until("no files") { phone.files().isEmpty() }
        take.finish()
        Thread.sleep(300)
        assertEquals(emptyList<Backend.Recording>(), backend.recordings())
        assertEquals(emptyList<String>(), phone.typed + phone.notified + phone.recent.list().map { it.text })
    }

    @Test
    fun `should leave nothing when a take is cancelled while its audio is being sent`() {
        repeat(20) {
            val take = phone.start()
            repeat(50) { take.say(ByteArray(3_200)) }
            until("the take to be sent") { phone.lives.isNotEmpty() }
            repeat(300) { take.say(ByteArray(3_200)) }
            take.cancel()
            until("nothing to be left") { phone.files().isEmpty() }
            phone.lives.clear()
        }
    }

    @Test
    fun `should still cancel when the process died before the server knew`() {
        val take = phone.start()
        take.say(speak(1, 2) + PAUSE)
        until("words") { said(1, 2) to "" in phone.lives }
        backend.tell("refuse")
        backend.tell("cut")
        take.cancel()
        phone.kill()
        backend.tell("accept")
        phone = Phone()
        phone.on { load() }
        until("no files") { phone.files().isEmpty() }
        assertEquals(emptyList<Backend.Recording>(), backend.recordings())
        assertEquals(emptyList<String>(), phone.notified)
    }

    @Test
    fun `should finish a take with the audio it has when the process was killed`() {
        val take = phone.start(TakeContext(app = "Notes"))
        take.say(speak(1, 2, 3) + PAUSE + speak(4))
        until("words") { phone.lives.any { it.second == said(4) } }
        phone.kill()
        backend.tell("restart")
        phone = Phone()
        phone.on { load() }
        until("notification") { phone.notified == listOf(written(1, 2, 3, 4)) }
        expectAllSaved(said(1, 2, 3, 4))
        assertEquals("Notes", backend.recordings().single().context.app)
        assertEquals(listOf(written(1, 2, 3, 4)), phone.recent.list().map { it.text })
    }

    @Test
    fun `should not tell twice when the process was killed between the text and saving`() {
        val take = phone.start()
        take.say(speak(1))
        take.finish()
        until("text") { phone.typed.size == 1 }
        until("saved") { phone.files().isEmpty() }
        // As if `saved` had never come.
        val id = take.file.id
        val left = TakeFile(File(folder.root, "takes/$id"), Sealer { key })
        left.create(TakeStart(backend.email, 1))
        left.append(speak(1), 3_200)
        left.markDelivered()
        phone.kill()
        phone = Phone()
        phone.on { load() }
        until("saved again") { phone.files().isEmpty() }
        assertEquals(emptyList<String>(), phone.notified)
        assertEquals(1, backend.recordings().size)
    }

    @Test
    fun `should free the bubble and tell later when the server can't be reached`() {
        backend.tell("refuse")
        val take = phone.start()
        take.say(speak(1, 2))
        take.finish()
        assertTrue(phone.on { waiting })
        until("giving up") { "late: unreachable" in phone.happened }
        assertEquals(false, phone.on { waiting })
        backend.tell("accept")
        phone.on { networkIsBack() }
        until("notification") { phone.notified == listOf(written(1, 2)) }
        assertEquals(emptyList<String>(), phone.typed)
        expectAllSaved(said(1, 2))
    }

    @Test
    fun `should type two texts in the order they were spoken when the first takes longer`() {
        backend.tell("hold")
        val first = phone.start()
        first.say(speak(1))
        first.finish()
        until("the first at the cleanup") { backend.status().texts == 1 }
        val second = phone.start()
        // An empty one needs no cleanup, so its result overtakes.
        second.say(PAUSE)
        second.finish()
        Thread.sleep(300)
        assertEquals(emptyList<String>(), phone.happened)
        backend.tell("release")
        until("both") { "empty" in phone.happened }
        assertEquals(listOf(written(1)), phone.typed)
        expectAllSaved(said(1))
    }

    @Test
    fun `should send every take once when many wait for the network`() {
        backend.tell("refuse")
        for (word in 1..5) {
            val take = phone.start()
            take.say(speak(word))
            take.finish()
        }
        phone.kill()
        phone = Phone()
        phone.on { load() }
        backend.tell("accept")
        phone.on { networkIsBack() }
        until("all") { phone.notified.size == 5 }
        // Which comes first isn't sure for takes from the same millisecond.
        assertEquals((1..5).map { written(it) }.sorted(), phone.notified.sorted())
        expectAllSaved(*(1..5).map { said(it) }.toTypedArray())
    }

    @Test
    fun `should keep the take until the same account is back when the device was revoked`() {
        backend.tell("revoke")
        val take = phone.start()
        until("refusal") { "unauthorized" in phone.happened }
        take.say(speak(1, 2))
        take.finish()
        assertEquals(null, phone.credentials.signedIn)
        phone.credentials.signIn("someone@example.com", backend.pair())
        phone.on { retryHeld() }
        Thread.sleep(300)
        assertEquals("nothing goes to another account", emptyList<Backend.Recording>(), backend.recordings())
        assertEquals(1, phone.on { unsent })
        phone.credentials.signIn(backend.email, backend.pair())
        phone.on { retryHeld() }
        until("notification") { phone.notified == listOf(written(1, 2)) }
        expectAllSaved(said(1, 2))
    }

    @Test
    fun `should finish in the background when the bubble goes away mid-take`() {
        val take = phone.start()
        take.say(speak(1, 2))
        phone.on { hide() }
        take.finish()
        until("notification") { phone.notified == listOf(written(1, 2)) }
        assertEquals(emptyList<String>(), phone.typed)
        expectAllSaved(said(1, 2))
    }

    @Test
    fun `should send a long take that is far more than the socket holds`() {
        backend.tell("refuse")
        val take = phone.start()
        // Ten minutes, nearly all of it silence.
        val minute = ByteArray(60 * 32_000)
        repeat(10) { take.say(minute) }
        take.say(speak(7))
        take.finish()
        backend.tell("accept")
        phone.on { networkIsBack() }
        until("text") { (phone.typed + phone.notified) == listOf(written(7)) }
        expectAllSaved(said(7))
    }

    @Test
    fun `should free the bubble when the server answers but gets the take no further`() {
        backend.tell("hold")
        val take = phone.start()
        take.say(speak(1, 2))
        take.finish()
        until("giving up") { "late: null" in phone.happened }
        assertEquals(false, phone.on { waiting })
        assertEquals(1, phone.on { unsent })
    }

    @Test
    fun `should tell a server that fails from one that can't be reached`() {
        val take = phone.start()
        take.say(speak(1) + PAUSE)
        until("words") { said(1) to "" in phone.lives }
        backend.tell("break")
        // The server gives up on its provider only while there is more to hear.
        for (word in 2..6) {
            take.say(speak(word))
            Thread.sleep(50)
        }
        until("the failure") { "transcription_unavailable" in phone.troubles }
        take.finish()
        until("giving up") { "late: transcription_unavailable" in phone.happened }
        assertEquals(false, phone.on { waiting })
    }

    @Test
    fun `should say why a take is held until the server takes it`() {
        backend.tell("no-model")
        val take = phone.start()
        until("refusal") { "transcription_unavailable" in phone.happened }
        take.say(speak(1))
        take.finish()
        assertEquals("transcription_unavailable", phone.on { refusal }?.code)
        phone.on { retryHeld() }
        Thread.sleep(300)
        assertEquals("transcription_unavailable", phone.on { refusal }?.code)
        backend.tell("model")
        phone.on { retryHeld() }
        until("notification") { phone.notified == listOf(written(1)) }
        assertEquals(null, phone.on { refusal }?.code)
    }

    @Test
    fun `should deliver this text and the next when the Keystore fails`() {
        for ((i, failure) in FlakyKey.Failure.entries.withIndex()) {
            val take = phone.start()
            take.say(speak(i + 1))
            until("words") { phone.lives.any { it.second == said(i + 1) } }
            key.failure = failure
            take.finish()
            until("text") { phone.typed.size == i + 1 }
            until("the take to go") { phone.files().isEmpty() }
            assertEquals(false, phone.on { waiting })
            key.failure = null
        }
        assertEquals(listOf(written(1), written(2)), phone.typed)
        assertEquals(setOf(written(1), written(2)), phone.recent.list().map { it.text }.toSet())
    }

    @Test
    fun `should have the account, the texts and the takes when they couldn't be read at first`() {
        phone.recent.add(RecentText("old", "old", 1))
        backend.tell("refuse")
        val take = phone.start()
        take.say(speak(1))
        phone.kill()

        key.failure = FlakyKey.Failure.PROVIDER
        phone = Phone()
        phone.on { load() }
        until("the take to be counted") { phone.on { unsent } == 1 }
        assertThrows(IOException::class.java) { phone.credentials.read() }
        assertEquals(emptyList<RecentText>(), phone.recent.list())
        assertThrows(IOException::class.java) { phone.recent.add(RecentText("new", "new", 2)) }
        key.failure = null

        assertEquals(backend.email, phone.credentials.signedIn?.email)
        assertEquals(listOf("new", "old"), phone.recent.list().map { it.text })
        backend.tell("accept")
        phone.on { retryHeld() }
        until("notification") { phone.notified == listOf(written(1)) }
        expectAllSaved(said(1))
    }

    /** What the gateway's models hear as these words. Sooth's would hear others. */
    private fun talk(vararg words: Int) = speak(0, *words.map { it + 1_000 }.toIntArray())

    @Test
    fun `should have someone's own models do it all, from when another device has connected them`() {
        backend.tell("connect")
        val take = phone.start()
        take.say(talk(1, 2) + PAUSE)
        until("live words") { said(1, 2) to "" in phone.lives }
        take.finish()
        until("text") { phone.typed == listOf(written(1, 2)) }
        expectAllSaved(said(1, 2))
        assertEquals("nothing went to Sooth's models", Backend.Status(0, 0), backend.status())

        backend.tell("lesson")
        val server = Server(http, backend.origin, backend.token)
        val learned = runBlocking { phone.settings.learn(server, Change("Osa", "Åsa", "Call Åsa.")) }
        assertEquals("Åsa", learned?.first)
        assertEquals(Backend.Status(0, 0), backend.status())
    }

    @Test
    fun `should keep a take until someone's own models are back`() {
        backend.tell("connect")
        backend.tell("gateway-away")
        val take = phone.start()
        take.say(talk(1, 2))
        until("trouble") { "Desk unreachable" in phone.troubles }
        take.finish()
        until("giving up") { "late: Desk unreachable" in phone.happened }
        assertEquals(1, phone.on { unsent })
        assertEquals(Backend.Status(0, 0), backend.status())
        backend.tell("gateway-back")
        phone.on { networkIsBack() }
        until("notification") { phone.notified == listOf(written(1, 2)) }
        expectAllSaved(said(1, 2))
    }

    @Test
    fun `should use Sooth's models meanwhile when someone chose that`() {
        backend.tell("connect")
        backend.tell("meanwhile")
        val take = phone.start()
        take.say(talk(1) + PAUSE)
        until("live words") { said(1) to "" in phone.lives }
        backend.tell("gateway-away")
        take.say(talk(2))
        take.finish()
        until("text") { (phone.typed + phone.notified) == listOf(written(1_001, 1_002)) }
        expectAllSaved(said(1_001, 1_002))
    }

    @Test
    fun `should go back to someone's own models when Sooth's may not go on`() {
        backend.tell("connect")
        backend.tell("meanwhile")
        backend.tell("gateway-away")
        val take = phone.start()
        take.say(speak(1) + PAUSE)
        until("live words") { said(1) to "" in phone.lives }
        backend.tell("not-meanwhile")
        backend.tell("cut")
        until("trouble") { "Desk unreachable" in phone.troubles }
        val before = backend.status()
        take.say(talk(2))
        take.finish()
        until("giving up") { "late: Desk unreachable" in phone.happened }
        assertEquals(before, backend.status())
        backend.tell("gateway-back")
        phone.on { networkIsBack() }
        until("notification") { phone.notified.size == 1 }
        until("saved") { phone.files().isEmpty() }
        assertEquals(1, backend.recordings().size)
        assertEquals(before, backend.status())
    }

    @Test
    fun `should let Sooth's models hear nothing before it knows that they may`() {
        backend.tell("connect")
        withoutSettings = true
        val take = phone.start()
        take.say(talk(1, 2))
        until("trouble") { phone.troubles.count { it == "unreachable" } > 1 }
        assertEquals(Backend.Status(0, 0), backend.status())
        withoutSettings = false
        phone.on { networkIsBack() }
        take.finish()
        until("text") { (phone.typed + phone.notified) == listOf(written(1, 2)) }
        expectAllSaved(said(1, 2))
        assertEquals(Backend.Status(0, 0), backend.status())
    }

    @Test
    fun `should keep a take for someone's own models until their settings can be read again`() {
        backend.tell("connect")
        backend.tell("gateway-away")
        val take = phone.start()
        take.say(talk(1, 2))
        take.finish()
        until("giving up") { "late: Desk unreachable" in phone.happened }
        for (email in listOf("other@example.com", backend.email)) {
            phone.vault.clear()
            phone.settings.clear()
            phone.credentials.signIn(email, backend.token)
            phone.on { signedIn() }
            Thread.sleep(SILENCE_MS)
        }
        assertEquals(1, phone.on { unsent })
        assertEquals(Backend.Status(0, 0), backend.status())
        backend.tell("gateway-back")
        phone.vault.unlock(backend.userId, backend.publicKey, backend.recoveryKey)
        phone.on { retryHeld() }
        until("notification") { phone.notified == listOf(written(1, 2)) }
        expectAllSaved(said(1, 2))
        assertEquals(Backend.Status(0, 0), backend.status())
    }

    @Test
    fun `should bring a recording home once the server is back, without hearing it again`() {
        backend.tell("connect")
        val take = phone.start()
        take.say(talk(1))
        until("live words") { phone.lives.isNotEmpty() }
        backend.tell("refuse")
        backend.tell("cut")
        take.finish()
        until("text") { phone.typed == listOf(written(1)) }
        assertEquals(1, phone.on { unsent })
        val heard = backend.tell("heard")
        backend.tell("accept")
        phone.on { networkIsBack() }
        expectAllSaved(said(1))
        assertEquals(heard, backend.tell("heard"))
    }

    @Test
    fun `should say so when the gateway doesn't know the link any more, and stay signed in`() {
        backend.tell("connect")
        // That is for one that can't be reached.
        backend.tell("meanwhile")
        backend.tell("unlink")
        val take = phone.start()
        until("refusal") { "Desk not_linked" in phone.happened }
        take.say(talk(1))
        take.finish()
        assertEquals(Problem("not_linked", "Desk"), phone.on { refusal })
        assertEquals(backend.email, phone.credentials.signedIn?.email)
        backend.tell("disconnect")
        runBlocking { phone.settings.latest(Server(http, backend.origin, backend.token)) }
        phone.on { retryHeld() }
        until("notification") { phone.notified == listOf(written(1_001)) }
    }

    @Test
    fun `should leave no audio when signing out with a take that can't be read`() {
        val dir = File(folder.root, "takes/take_0123").apply { mkdirs() }
        File(dir, "start").writeBytes(ByteArray(64))
        File(dir, "audio").writeBytes(speak(1, 2))
        phone.on { load().join() }
        phone.on { clear() }
        assertEquals(emptyList<String>(), phone.files())
    }
}
