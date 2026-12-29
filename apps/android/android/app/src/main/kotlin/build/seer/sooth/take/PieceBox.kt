package build.seer.sooth.take

import java.nio.ByteBuffer
import java.security.GeneralSecurityException
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

private const val NONCE_BYTES = 12
private const val TAG_BITS = 128
private const val ID_BYTES = 16
private const val SMALLEST_BYTES = 256

/** Seals and opens what the devices of an account write for each other. packages/crypto/src/pieces.ts explains it. */
class PieceBox(secret: ByteArray) {
    private val master = hmac(ByteArray(HASH_BYTES), secret)
    private val contentKey = SecretKeySpec(derive("sooth/pieces/v1/content"), "AES")
    private val idKey = derive("sooth/pieces/v1/id")

    fun idOf(name: String): String = Base64.getUrlEncoder().withoutPadding()
        .encodeToString(hmac(idKey, name.encodeToByteArray()).copyOf(ID_BYTES))

    fun seal(id: String, version: Int, text: String): String {
        val content = text.encodeToByteArray()
        var size = SMALLEST_BYTES
        while (size < Int.SIZE_BYTES + content.size) size *= 2
        val padded = ByteBuffer.allocate(size).putInt(content.size).put(content).array()
        val nonce = ByteArray(NONCE_BYTES).also(SecureRandom()::nextBytes)
        return Base64.getEncoder()
            .encodeToString(nonce + cipher(Cipher.ENCRYPT_MODE, nonce, id, version).doFinal(padded))
    }

    /** Throws a [GeneralSecurityException] when it isn't this version of this piece of this account. */
    fun open(id: String, version: Int, sealed: String): String {
        val bytes = Base64.getDecoder().decode(sealed)
        if (bytes.size < NONCE_BYTES) throw GeneralSecurityException("Too short")
        val padded = cipher(Cipher.DECRYPT_MODE, bytes.copyOf(NONCE_BYTES), id, version)
            .doFinal(bytes, NONCE_BYTES, bytes.size - NONCE_BYTES)
        val length = ByteBuffer.wrap(padded).getInt()
        return String(padded, Int.SIZE_BYTES, length)
    }

    /** The second half of HKDF, which needs one round for a key of this length. */
    private fun derive(info: String) = hmac(master, info.encodeToByteArray() + byteArrayOf(1))

    private fun cipher(mode: Int, nonce: ByteArray, id: String, version: Int) =
        Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(mode, contentKey, GCMParameterSpec(TAG_BITS, nonce))
            updateAAD("$id|$version".encodeToByteArray())
        }
}
