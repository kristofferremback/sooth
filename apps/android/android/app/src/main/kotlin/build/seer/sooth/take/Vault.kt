package build.seer.sooth.take

import java.io.File
import java.security.GeneralSecurityException
import java.security.MessageDigest
import java.util.Base64
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

private const val ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
private const val CHECKSUM_BYTES = 3
private const val RECOVERY_KEY_LENGTH = (X25519_KEY_BYTES + CHECKSUM_BYTES) * 8 / 5

enum class Part { AUDIO, PAYLOAD }

/** The account's recovery key, for opening what the server has sealed. Only on the phone once someone has typed it. */
class Vault(private val file: File, private val sealer: Sealer) {
    @Serializable
    private class Key(val userId: String, val secret: ByteArray) {
        val pieces by lazy { PieceBox(secret) }
        val sealTo by lazy { SealTo(userId, Base64.getEncoder().encodeToString(publicKeyOf(secret))) }
    }

    enum class Answer { OPEN, INVALID, OTHER_ACCOUNT }

    private var key: Key? = null
    private var isRead = false

    /** Throws when that can't be read right now, which isn't the same as not having it. */
    val isOpen: Boolean
        get() = read() != null

    /** Whose key it is. Null without one, and may throw like [isOpen]. */
    val userId: String?
        get() = read()?.userId
    val pieces: PieceBox?
        get() = read()?.pieces
    val sealTo: SealTo?
        get() = read()?.sealTo

    fun unlock(userId: String, publicKey: ByteArray, recoveryKey: String): Answer {
        val secret = readRecoveryKey(recoveryKey) ?: return Answer.INVALID
        if (!publicKeyOf(secret).contentEquals(publicKey)) return Answer.OTHER_ACCOUNT
        val next = Key(userId, secret)
        synchronized(this) {
            sealer.write(file, Json.encodeToString(next).encodeToByteArray())
            key = next
            isRead = true
        }
        return Answer.OPEN
    }

    /** Throws a [GeneralSecurityException] when it isn't this part of this recording of this account. */
    fun open(recordingId: String, part: Part, sealed: ByteArray): ByteArray {
        val key = checkNotNull(read()) { "There is no key" }
        return open(key.secret, sealed, aad(key, recordingId, part))
    }

    /** For the key itself, so whatever the server says the public one is doesn't matter. */
    fun seal(recordingId: String, part: Part, content: ByteArray): ByteArray {
        val key = checkNotNull(read()) { "There is no key" }
        return seal(publicKeyOf(key.secret), content, aad(key, recordingId, part))
    }

    @Synchronized
    fun clear() {
        key = null
        isRead = true
        file.delete()
    }

    @Synchronized
    private fun read(): Key? {
        if (!isRead) key = sealer.read(file)?.let { Json.decodeFromString<Key>(it.decodeToString()) }
        isRead = true
        return key
    }

    private fun aad(key: Key, recordingId: String, part: Part) =
        "${key.userId}|$recordingId|${part.name.lowercase()}".encodeToByteArray()
}

/** What packages/crypto makes in `createRecoveryKey`. Null when it isn't one, or has a mistake in it. */
fun readRecoveryKey(typed: String): ByteArray? {
    val text = typed.uppercase().filterNot { it.isWhitespace() || it == '-' }
        .replace('O', '0').replace('I', '1').replace('L', '1')
    if (text.length != RECOVERY_KEY_LENGTH) return null
    val bytes = ByteArray(X25519_KEY_BYTES + CHECKSUM_BYTES)
    var buffer = 0
    var bits = 0
    var at = 0
    for (char in text) {
        val value = ALPHABET.indexOf(char)
        if (value < 0) return null
        buffer = (buffer shl 5) or value
        bits += 5
        if (bits >= 8) {
            bits -= 8
            bytes[at++] = (buffer shr bits).toByte()
        }
        buffer = buffer and ((1 shl bits) - 1)
    }
    val secret = bytes.copyOf(X25519_KEY_BYTES)
    val checksum = MessageDigest.getInstance("SHA-256").digest(secret).copyOf(CHECKSUM_BYTES)
    return secret.takeIf { checksum.contentEquals(bytes.copyOfRange(X25519_KEY_BYTES, bytes.size)) }
}
