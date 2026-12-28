package build.seer.sooth.take

import java.io.File
import java.io.IOException
import java.security.GeneralSecurityException
import java.security.ProviderException
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val IV_BYTES = 12
private const val TAG_BITS = 128

/** Encrypts small files with a key that, on a phone, never leaves the Keystore. */
class Sealer(key: () -> SecretKey) {
    private val key by lazy(key)

    /**
     * Null when there is no file, or when the key that it was written with is gone for good. The Keystore can also fail
     * for a moment: that is an [IOException], and the file must be left as it is.
     */
    fun read(file: File): ByteArray? {
        if (!file.exists()) return null
        val sealed = file.readBytes()
        if (sealed.size <= IV_BYTES) return null
        return try {
            crypt(Cipher.DECRYPT_MODE, GCMParameterSpec(TAG_BITS, sealed, 0, IV_BYTES)) {
                it.doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES)
            }
        } catch (error: AEADBadTagException) {
            logFailure("Opening ${file.name}", error)
            null
        }
    }

    /** The file has either its old or its new content, whenever the process dies. */
    fun write(file: File, content: ByteArray) {
        val sealed = crypt(Cipher.ENCRYPT_MODE, null) { it.iv + it.doFinal(content) }
        val next = File(file.path + ".next")
        next.writeBytes(sealed)
        if (!next.renameTo(file)) throw IOException("Couldn't replace ${file.name}")
    }

    private fun crypt(mode: Int, spec: GCMParameterSpec?, run: (Cipher) -> ByteArray): ByteArray = try {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(mode, key, spec)
        run(cipher)
    } catch (error: AEADBadTagException) {
        throw error
    } catch (error: GeneralSecurityException) {
        throw IOException("The Keystore failed", error)
    } catch (error: ProviderException) {
        throw IOException("The Keystore failed", error)
    }
}
