package build.seer.sooth.take

import java.io.ByteArrayInputStream
import java.io.IOException
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.util.Base64
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import kotlinx.serialization.Serializable
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** A computer that is off, or on another network, doesn't answer at all. */
const val GATEWAY_OPENS_WITHIN_MS = 5_000L

/** A long text is tidied up piece by piece. */
private const val GATEWAY_ANSWERS_WITHIN_MS = 120_000L
private const val SAVED_WITHIN_MS = 60_000L

/** The gateway doesn't know its link any more. */
const val NOT_LINKED = "not_linked"
const val SAVE_FAILED = "save_failed"

/**
 * Someone's own computer that hears and tidies up for them, in place of Sooth's models. What it is asked is in
 * packages/protocol/src/gateway.ts, and packages/client/src/gateway.ts is the TypeScript side.
 */
data class Gateway(
    val name: String,
    val url: String,
    val secret: String,
    /** The only one to trust there, as base64 of its DER. Null for one that anyone would trust, or for http. */
    val certificate: String?,
    /** Whether Sooth's models do it while this one can't be reached. */
    val meanwhile: Boolean,
) {
    fun reach(http: OkHttpClient) = Server(trusting(http, certificate), url, secret)
}

/** Only they can open what a gateway makes. */
@Serializable
data class SealTo(val userId: String, val publicKey: String)

/** For a take that someone's own models hear. */
data class OwnModels(val gateway: Gateway, val sealTo: SealTo)

/** For a gateway: with a certificate, it trusts no other. */
fun trusting(http: OkHttpClient, certificate: String?): OkHttpClient {
    val builder = http.newBuilder()
        .connectTimeout(GATEWAY_OPENS_WITHIN_MS, TimeUnit.MILLISECONDS)
        .readTimeout(GATEWAY_ANSWERS_WITHIN_MS, TimeUnit.MILLISECONDS)
    if (certificate == null) return builder.build()
    val trusted = CertificateFactory.getInstance("X.509")
        .generateCertificate(ByteArrayInputStream(Base64.getDecoder().decode(certificate)))
    val only = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
        load(null)
        setCertificateEntry("gateway", trusted)
    }
    val managers = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
        .apply { init(only) }.trustManagers
    val sockets = SSLContext.getInstance("TLS").apply { init(null, managers, null) }.socketFactory
    return builder.sslSocketFactory(sockets, managers.single() as X509TrustManager).build()
}

/**
 * Takes what a gateway made of a take to where it is kept. Can be done again. Throws a [RefusedException], with [GONE]
 * when the gateway has lost it.
 */
suspend fun bringHome(id: String, gateway: Server, name: String, home: Server) {
    val path = "/api/recordings/$id"
    val (found, sealed) = gateway.answerTo(name) { request("$path/sealed") }
    when (found) {
        200 -> Unit
        401 -> throw RefusedException(NOT_LINKED, name)
        404 -> throw RefusedException(GONE, name)
        else -> throw RefusedException(FAILED, name)
    }
    val patient = home.http.newBuilder().readTimeout(SAVED_WITHIN_MS, TimeUnit.MILLISECONDS).build()
    val (saved) = Server(patient, home.origin, home.token).answerTo(null) { request(path).put(sealed.toRequestBody()) }
    when (saved) {
        in 200..299 -> Unit
        401 -> throw RefusedException(UNAUTHORIZED)
        // Sent again, it would only be refused again.
        in 400..499 -> throw RefusedException(SAVE_FAILED)
        else -> throw RefusedException(FAILED)
    }
    try {
        gateway.http.newCall(gateway.request(path).delete().build()).answer()
    } catch (error: IOException) {
        // The gateway throws it away after a while.
        logFailure("Cleaning up at the gateway", error)
    }
}

private suspend fun Server.answerTo(name: String?, ask: Server.() -> Request.Builder) = try {
    http.newCall(ask().build()).answer()
} catch (error: IOException) {
    logFailure("Bringing a recording home", error)
    throw RefusedException(UNREACHABLE, name)
}
