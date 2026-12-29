package build.seer.sooth.take

import java.security.GeneralSecurityException
import java.security.KeyFactory
import java.security.PrivateKey
import java.security.PublicKey
import java.security.SecureRandom
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

// The same encryption as packages/crypto/src/index.ts, which explains it: HPKE base mode (RFC 9180).

const val X25519_KEY_BYTES = 32
private const val TAG_BYTES = 16
private const val HASH_BYTES = 32
private const val NONCE_BYTES = 12
private val INFO = "sooth/v1".encodeToByteArray()
private val VERSION = "HPKE-v1".encodeToByteArray()
private val KEM = "KEM".encodeToByteArray() + byteArrayOf(0, 0x20)
private val SUITE = "HPKE".encodeToByteArray() + byteArrayOf(0, 0x20, 0, 1, 0, 2)
private val NOTHING = ByteArray(0)

private val PRIVATE_KEY_PREFIX = "302e020100300506032b656e04220420".hexToByteArray()
private val PUBLIC_KEY_PREFIX = "302a300506032b656e032100".hexToByteArray()
private val BASE_POINT = ByteArray(X25519_KEY_BYTES).also { it[0] = 9 }

fun publicKeyOf(secret: ByteArray): ByteArray = agree(secret, BASE_POINT)

fun seal(publicKey: ByteArray, content: ByteArray, aad: ByteArray): ByteArray {
    val ephemeral = ByteArray(X25519_KEY_BYTES).also(SecureRandom()::nextBytes)
    val encapsulated = publicKeyOf(ephemeral)
    val cipher = cipher(Cipher.ENCRYPT_MODE, agree(ephemeral, publicKey), encapsulated + publicKey, aad)
    val sealed = encapsulated.copyOf(X25519_KEY_BYTES + content.size + TAG_BYTES)
    cipher.doFinal(content, 0, content.size, sealed, X25519_KEY_BYTES)
    return sealed
}

/** Throws a [GeneralSecurityException] when it was sealed for another key or place, or has changed. */
fun open(secret: ByteArray, sealed: ByteArray, aad: ByteArray): ByteArray {
    if (sealed.size < X25519_KEY_BYTES + TAG_BYTES) throw GeneralSecurityException("Too short")
    val encapsulated = sealed.copyOf(X25519_KEY_BYTES)
    val cipher =
        cipher(Cipher.DECRYPT_MODE, agree(secret, encapsulated), encapsulated + publicKeyOf(secret), aad)
    return cipher.doFinal(sealed, X25519_KEY_BYTES, sealed.size - X25519_KEY_BYTES)
}

private fun agree(secret: ByteArray, publicKey: ByteArray): ByteArray {
    val keys = KeyFactory.getInstance("XDH")
    val ours: PrivateKey = keys.generatePrivate(PKCS8EncodedKeySpec(PRIVATE_KEY_PREFIX + secret))
    val theirs: PublicKey = keys.generatePublic(X509EncodedKeySpec(PUBLIC_KEY_PREFIX + publicKey))
    return KeyAgreement.getInstance("XDH").run {
        init(ours)
        doPhase(theirs, true)
        generateSecret()
    }
}

private fun cipher(mode: Int, agreed: ByteArray, keys: ByteArray, aad: ByteArray): Cipher {
    val shared = expand(KEM, extract(KEM, NOTHING, "eae_prk", agreed), "shared_secret", keys, HASH_BYTES)
    val context = byteArrayOf(0) + extract(SUITE, NOTHING, "psk_id_hash", NOTHING) +
        extract(SUITE, NOTHING, "info_hash", INFO)
    val secret = extract(SUITE, shared, "secret", NOTHING)
    val key = SecretKeySpec(expand(SUITE, secret, "key", context, HASH_BYTES), "AES")
    val nonce = expand(SUITE, secret, "base_nonce", context, NONCE_BYTES)
    return Cipher.getInstance("AES/GCM/NoPadding").apply {
        init(mode, key, GCMParameterSpec(TAG_BYTES * 8, nonce))
        updateAAD(aad)
    }
}

/** An empty salt is the same as one of zeros, which Java wants. */
private fun extract(suite: ByteArray, salt: ByteArray, label: String, input: ByteArray): ByteArray =
    hmac(salt.ifEmpty { ByteArray(HASH_BYTES) }, VERSION + suite + label.encodeToByteArray() + input)

/** Never needs more than one round. */
private fun expand(suite: ByteArray, key: ByteArray, label: String, info: ByteArray, length: Int): ByteArray =
    hmac(key, byteArrayOf(0, length.toByte()) + VERSION + suite + label.encodeToByteArray() + info + byteArrayOf(1))
        .copyOf(length)

private fun ByteArray.ifEmpty(other: () -> ByteArray) = if (isEmpty()) other() else this

private fun hmac(key: ByteArray, input: ByteArray): ByteArray = Mac.getInstance("HmacSHA256").run {
    init(SecretKeySpec(key, "HmacSHA256"))
    doFinal(input)
}
