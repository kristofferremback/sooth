package build.seer.sooth

import build.seer.sooth.take.AccountSettings
import build.seer.sooth.take.Downsampler
import build.seer.sooth.take.Part
import build.seer.sooth.take.PieceBox
import build.seer.sooth.take.RefusedException
import build.seer.sooth.take.Sealer
import build.seer.sooth.take.Server
import build.seer.sooth.take.TakeContext
import build.seer.sooth.take.TakeEvent
import build.seer.sooth.take.TakeFile
import build.seer.sooth.take.TakeSettings
import build.seer.sooth.take.UNAUTHORIZED
import build.seer.sooth.take.Vault
import build.seer.sooth.take.Wishes
import build.seer.sooth.take.fetchAudio
import build.seer.sooth.take.readRecoveryKey
import build.seer.sooth.take.runAgain
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.ShortBuffer
import java.security.GeneralSecurityException
import java.util.Base64
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import javax.crypto.KeyGenerator
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlinx.coroutines.runBlocking
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private val DEEPGRAM =
    TakeSettings(transcriptionModel = "deepgram/nova-3", cleanupModel = "openai/gpt-6-luna", cleanupLevel = "full")

/** What the phone does with recordings that the server has sealed, against the real server and its encryption. */
class RecordingsTest {
    @get:Rule
    val folder = TemporaryFolder()
    private val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    private val backend = Backend()
    private val server = Server(OkHttpClient(), backend.origin, backend.token)
    private val vault by lazy { newVault() }

    private fun newVault() = Vault(File(folder.root, "key"), Sealer { key })

    private fun unlock() = vault.unlock(backend.userId, backend.publicKey, backend.recoveryKey)

    @After
    fun tearDown() = backend.close()

    @Test
    fun `should open and seal recordings only with the account's own recovery key`() {
        val recording = backend.record()
        val payload = Base64.getDecoder().decode(recording.payload)
        val mistyped = backend.recoveryKey.replaceRange(0, 1, if (backend.recoveryKey[0] == 'A') "B" else "A")
        assertEquals(Vault.Answer.INVALID, vault.unlock(backend.userId, backend.publicKey, mistyped))
        assertEquals(Vault.Answer.OTHER_ACCOUNT, vault.unlock(backend.userId, ByteArray(32), backend.recoveryKey))
        assertFalse(vault.isOpen)

        // As someone may paste it.
        val pasted = " ${backend.recoveryKey.lowercase().replace('-', ' ').replace('0', 'o')}\n"
        assertEquals(Vault.Answer.OPEN, vault.unlock(backend.userId, backend.publicKey, pasted))
        val later = newVault()
        assertTrue(later.open(recording.id, Part.PAYLOAD, payload).decodeToString().contains(written(1, 2)))
        assertEquals("OggS", runBlocking { fetchAudio(server, later, recording.id) }.copyOf(4).decodeToString())
        assertThrows(GeneralSecurityException::class.java) { later.open("take_other", Part.PAYLOAD, payload) }

        val next = """{"text":"New","raw":"new","cleanup":"cleaned","words":[],
            "context":{"terms":[],"before":"","after":"","app":""}}"""
        val sealed = Base64.getEncoder().encodeToString(
            later.seal(recording.id, Part.PAYLOAD, next.encodeToByteArray()),
        )
        put(recording.id, sealed)
        assertEquals(listOf("New"), backend.recordings().map { it.text })

        later.clear()
        assertFalse(newVault().isOpen)
    }

    private fun put(id: String, payload: String) {
        val body = """{"payload":"$payload","transcriptionModel":"${DEEPGRAM.transcriptionModel}",
            "cleanupModel":"${DEEPGRAM.cleanupModel}","cleanupLevel":"${DEEPGRAM.cleanupLevel}"}"""
        val request = Request.Builder().url("${server.origin}/api/recordings/$id/payload")
            .header("authorization", "Bearer ${server.token}")
            .put(body.toRequestBody("application/json".toMediaType())).build()
        assertEquals(204, server.http.newCall(request).execute().use { it.code })
    }

    private fun again(settings: TakeSettings = DEEPGRAM): TakeEvent.Result = runBlocking {
        val file = TakeFile.create(folder.root, Sealer { key })
        File(folder.root, file.id).mkdirs()
        try {
            runAgain(server, file, TakeContext(before = "Hello"), Wishes(settings, emptyList())) { added ->
                for (word in listOf(speak(3), speak(4), PAUSE)) {
                    file.append(word, word.size)
                    added()
                }
            }
        } finally {
            assertFalse(file.exists())
        }
    }

    @Serializable
    private data class Vector(
        val recoveryKey: String,
        val name: String,
        val id: String,
        val version: Int,
        val text: String,
        val sealed: String,
    )

    @Test
    fun `should seal pieces the way the other devices do`() {
        val file = File(checkNotNull(System.getProperty("sooth.repository")), "packages/crypto/test/pieces.json")
        val vector = Json.decodeFromString<Vector>(file.readText())
        val pieces = PieceBox(checkNotNull(readRecoveryKey(vector.recoveryKey)))
        assertEquals(vector.id, pieces.idOf(vector.name))
        assertEquals(vector.text, pieces.open(vector.id, vector.version, vector.sealed))
        val sealed = pieces.seal(vector.id, 4, vector.text)
        assertEquals(vector.sealed.length, sealed.length)
        assertEquals(vector.text, pieces.open(vector.id, 4, sealed))
        assertThrows(GeneralSecurityException::class.java) { pieces.open(vector.id, 5, sealed) }
    }

    @Test
    fun `should have the settings of the account, also when the server can't be reached`() {
        fun settings(vault: Vault = newVault()) = AccountSettings(File(folder.root, "settings"), Sealer { key }, vault)
        fun latest(settings: AccountSettings) = runBlocking { settings.latest(server) }.settings
        assertEquals(TakeSettings(), latest(settings()))
        unlock()
        val first = TakeSettings(
            listOf("Threa"), "deepgram/nova-3", languages = emptyList(), onlyLanguages = false, mishearings = emptyList(),
        )
        val settings = settings()
        assertEquals(first, latest(settings))
        backend.tell("other-words")
        assertEquals(first.copy(words = listOf("Åsa")), latest(settings))
        backend.tell("refuse")
        assertEquals(first.copy(words = listOf("Åsa")), latest(settings()))

        settings.clear()
        assertFalse(File(folder.root, "settings").exists())
    }

    @Test
    fun `should write audio out again without saving it, or say why it can't`() {
        assertEquals(TakeEvent.Result(written(3, 4), said(3, 4), "cleaned", own = false), again())
        assertEquals(TakeEvent.Result(said(3, 4), said(3, 4), "off", own = false), again(DEEPGRAM.copy(cleanupLevel = "off")))
        val unavailable = DEEPGRAM.copy(transcriptionModel = "assemblyai/stt-3.7-realtime")
        assertEquals(
            "transcription_unavailable",
            assertThrows(RefusedException::class.java) { again(unavailable) }.problem.code,
        )
        assertEquals(emptyList<Backend.Recording>(), backend.recordings())
        backend.tell("revoke")
        assertEquals(UNAUTHORIZED, assertThrows(RefusedException::class.java) { again() }.problem.code)
        unlock()
        assertEquals(
            UNAUTHORIZED,
            assertThrows(RefusedException::class.java) { runBlocking { fetchAudio(server, vault, "take_any") } }.problem.code,
        )
    }

    @Test
    fun `should keep a voice and lose what the lower rate can't have, whatever the pieces`() {
        fun loudest(hertz: Int): Int {
            val tone = ShortArray(48_000) { (10_000 * sin(2 * PI * hertz * it / 48_000)).toInt().toShort() }
            val downsampler = Downsampler(3, channels = 1)
            val pieces = tone.toList().chunked(961).map { downsampler.add(ShortBuffer.wrap(it.toShortArray())) }
            val all = (pieces + downsampler.end()).fold(ByteArray(0), ByteArray::plus)
            val samples = ShortArray(all.size / 2)
            ByteBuffer.wrap(all).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(samples)
            assertEquals(16_000, samples.size)
            return samples.drop(100).dropLast(100).maxOf { abs(it.toInt()) }
        }
        assertTrue(loudest(1_000) in 9_800..10_200)
        assertTrue(loudest(5_000) in 9_800..10_200)
        assertTrue(loudest(10_000) < 100)
    }
}
