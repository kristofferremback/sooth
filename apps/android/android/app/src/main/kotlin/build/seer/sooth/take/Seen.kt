package build.seer.sooth.take

import java.io.File

/**
 * What the app's screens last showed of the account, so that they are whole before the server has answered. Only the app
 * knows what is in it.
 */
class Seen(private val file: File, private val sealer: Sealer, private val credentials: Credentials) {
    @Synchronized
    fun read(): String? = sealer.read(file)?.decodeToString()

    /** Not for someone who has signed out meanwhile. */
    @Synchronized
    fun write(token: String, seen: String) {
        if (credentials.signedIn?.token == token) sealer.write(file, seen.encodeToByteArray())
    }

    /** Once nobody can write with the old token any more. */
    @Synchronized
    fun clear() {
        file.delete()
    }
}
