package build.seer.sooth

import build.seer.sooth.take.Credentials
import build.seer.sooth.take.Sealer
import java.io.File
import javax.crypto.KeyGenerator
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class DiagnosticsTest {
    @get:Rule
    val folder = TemporaryFolder()

    @Test
    fun `should keep what went wrong until the server has it, and then send it once`() = Backend().use { backend ->
        val http = OkHttpClient()
        val scope = CoroutineScope(Job())
        val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        val credentials = Credentials(File(folder.root, "account"), Sealer { key })
        fun process() =
            Diagnostics(File(folder.root, "diagnostics"), http, backend.origin, credentials, scope, "abc123", "A phone")
        fun send() = runBlocking { process().send().join() }

        process().keep("crash", "before signing in")
        send()
        credentials.signIn(backend.email, backend.token)
        backend.tell("refuse")
        send()
        // More than the server takes at once.
        for (i in 1..25) process().keep("failure", "$i")
        File(folder.root, "diagnostics").appendText("""{"at":12,"ki""" + "\n")
        assertEquals(emptyList<Backend.Diagnostic>(), backend.diagnostics())

        backend.tell("accept")
        send()
        send()
        val expected = listOf("crash" to "before signing in") + (1..25).map { "failure" to "$it" }
        assertEquals(expected, backend.diagnostics().map { it.kind to it.detail })
        assertEquals("abc123" to "A phone", backend.diagnostics().first().let { it.app to it.phone })
        scope.cancel()
        http.dispatcher.executorService.shutdown()
    }
}
