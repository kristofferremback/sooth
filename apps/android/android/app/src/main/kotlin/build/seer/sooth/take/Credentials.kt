package build.seer.sooth.take

import java.io.File
import java.io.IOException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
data class Account(
    val email: String,
    /** Null when the server no longer takes it. Whose takes and texts are on the phone is still known then. */
    val token: String?,
)

/** Who is signed in. */
class Credentials(private val file: File, private val sealer: Sealer) {
    private var stored: Account? = null
    private var isRead = false

    /** Throws when that can't be read right now, which isn't the same as being signed out. */
    @Synchronized
    fun read(): Account? {
        if (!isRead) stored = sealer.read(file)?.let { Json.decodeFromString<Account>(it.decodeToString()) }
        isRead = true
        return stored
    }

    val account: Account?
        get() = try {
            read()
        } catch (error: IOException) {
            logFailure("Reading the account", error)
            null
        }

    val signedIn: Account?
        get() = account?.takeIf { it.token != null }

    fun signIn(email: String, token: String) {
        val next = Account(email, token)
        write(next)
        keep(next)
    }

    /** Another sign-in may have replaced the token while the server was refusing it. */
    fun reject(token: String) {
        val current = account
        if (current?.token != token) return
        val next = current.copy(token = null)
        keep(next)
        try {
            write(next)
        } catch (error: IOException) {
            // The server will refuse it again.
            logFailure("Keeping that the token was refused", error)
        }
    }

    fun clear() {
        keep(null)
        file.delete()
    }

    @Synchronized
    private fun keep(next: Account?) {
        stored = next
        isRead = true
    }

    private fun write(next: Account) = sealer.write(file, Json.encodeToString(next).encodeToByteArray())
}
