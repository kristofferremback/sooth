package build.seer.sooth.take

import java.io.File
import java.security.GeneralSecurityException
import java.security.SecureRandom

private val PURPOSE = "recovery key".encodeToByteArray()

/** The one-time key that a browser locks the recovery key with: packages/protocol/src/link.ts tells more. */
class LinkKey(private val file: File, private val sealer: Sealer) {
    /** Gives the public one. */
    fun make(): ByteArray {
        val secret = ByteArray(X25519_KEY_BYTES).also(SecureRandom()::nextBytes)
        sealer.write(file, secret)
        return publicKeyOf(secret)
    }

    /** The recovery key. Null when it was locked for another link. */
    fun open(sealedKey: ByteArray): String? = try {
        sealer.read(file)?.let { open(it, sealedKey, PURPOSE).decodeToString() }
    } catch (error: GeneralSecurityException) {
        logFailure("Opening the key from the browser", error)
        null
    }

    fun clear() {
        file.delete()
    }
}
