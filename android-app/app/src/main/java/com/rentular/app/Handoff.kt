package com.rentular.app

import java.net.URI
import java.net.URISyntaxException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Locale

/**
 * Every decision the app makes on its own during a social sign-in handoff.
 * Plain Kotlin on java.security and java.net.URI so it runs in JVM unit tests,
 * exactly like [ServerUrl]. Nothing here touches the Android framework, so the
 * hashing, the URL shapes, the canonical-origin gate and the user agent rule
 * can all be proved without a device.
 *
 * Two rules hold for every member below. The verifier is a device-held secret
 * (D-23): it travels in a POST body and nowhere else, never in a URL. The code
 * is a bearer credential for a whole session (D-25): the app never builds a URL
 * that contains one, and it is read out of a link fragment rather than a query
 * string, because a query string reaches server logs. Neither value belongs in
 * a log line.
 *
 * Lowercase hex throughout, never an encoder out of android.util or java.util:
 * the first is absent from the JVM test classpath and the second needs API 26
 * while minSdk is 21.
 */
object Handoff {
    /** Second user agent token, present only on a canonical origin (D-14). */
    const val UA_TOKEN = "RentularAppLinks/1"

    /** The in-page link the login screen uses to ask the app for a handoff. */
    const val SENTINEL_PATH = "/app/social-signin"

    const val START_PATH = "/api/app-handoff/start"
    const val CLAIM_PATH = "/api/app-handoff/claim"
    const val EXCHANGE_PATH = "/api/app-handoff/exchange"

    /** Only www, because the manifest declares only www (D-26). */
    const val RETURN_HOST = "www.rentular.com"
    const val RETURN_PATH = "/app/auth/handoff"

    /** How long a started handoff stays claimable, matching the server window. */
    const val PENDING_TTL_MS = 600_000L

    /** Gap between two claim polls on the fallback path. */
    const val POLL_INTERVAL_MS = 2_000L

    /** The closed set of providers the app will open a tab for. */
    val PROVIDERS: Set<String> = setOf("google", "facebook", "twitter")

    /** What the app holds while the browser leg is running. */
    data class Pending(val verifier: String, val provider: String, val startedAtMs: Long)

    private const val HTTPS_PORT = 443
    private const val CANONICAL_DOMAIN = "rentular.com"
    private const val HEX_DIGITS = "0123456789abcdef"

    /** Must match PAIRING_DOMAIN in packages/shared/src/appHandoff.ts. */
    private const val PAIRING_DOMAIN = "rentular-app-handoff-pairing:v1:"

    /** Must match APP_HANDOFF_PAIRING_CODE_LENGTH in the shared module. */
    const val PAIRING_CODE_LENGTH = 4
    private val HEX64 = Regex("""^[0-9a-f]{64}$""")
    private val FRAGMENT_CODE = Regex("""^c=([0-9a-f]{64})$""")
    private val BODY_CODE = Regex("\"code\"\\s*:\\s*\"([0-9a-f]{64})\"")

    /** A fresh 32 byte verifier as 64 lowercase hex characters. */
    fun newVerifier(random: SecureRandom = SecureRandom()): String {
        val bytes = ByteArray(32)
        random.nextBytes(bytes)
        return bytes.toHex()
    }

    /**
     * The challenge for [verifier]: sha256 over the verifier string itself, not
     * over the bytes it spells. The server hashes it the same way, and one
     * shared test vector pins both sides to that choice.
     */
    fun challengeFor(verifier: String): String =
        MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.UTF_8)).toHex()

    /**
     * The four characters this app shows the user to type into the confirm page
     * when the App Link could not deliver.
     *
     * It is what proves the person at that page can see this device. Without it
     * one tap on a link an attacker sent hands them the session, because the
     * page cannot tell their /start from ours (review finding CR-01). The app
     * derives the code from a challenge made on the device after any such link
     * was sent, so an attacker cannot make this screen show their code.
     *
     * Derivation and domain separator must stay identical to pairingCodeFor in
     * packages/shared/src/appHandoff.ts. One shared vector in HandoffTest and in
     * the API suite pins both sides to it, the same way challengeFor is pinned.
     */
    fun pairingCodeFor(challenge: String): String =
        MessageDigest.getInstance("SHA-256")
            .digest((PAIRING_DOMAIN + challenge).toByteArray(Charsets.UTF_8))
            .toHex()
            .substring(0, PAIRING_CODE_LENGTH)
            .uppercase(Locale.ROOT)

    /** True for exactly 64 lowercase hex characters. */
    fun isHex64(value: String?): Boolean = value != null && HEX64.matches(value)

    /**
     * A fresh token proving an ACTION_HANDOFF_RETURN intent came from this
     * app's own HandoffActivity rather than from another app on the device.
     *
     * MainActivity is exported, as a LAUNCHER activity must be, and an explicit
     * intent ignores intent filters entirely, so any installed app can send it
     * ACTION_HANDOFF_RETURN carrying a hex64 extra of its own choosing. Without
     * this check that forged intent reaches onHandoffCode, which clears the
     * pending handoff and stops the poll, aborting a sign-in that was about to
     * succeed and leaving the real code on the server unclaimed (review finding
     * WR-03).
     *
     * The token is written to the app's private preferences beside the
     * verifier, which no other app can read, so a forged intent cannot carry a
     * matching one. Same generator as a verifier: 32 bytes of SecureRandom.
     */
    fun newReturnToken(random: SecureRandom = SecureRandom()): String = newVerifier(random)

    /**
     * Constant-time comparison of the return token. The token is not guessable
     * byte by byte over this path, since a wrong one simply falls through to the
     * poll with nothing learned, but a comparison that short-circuits is the
     * kind of thing that gets copied to somewhere it does matter.
     */
    fun tokensMatch(expected: String?, candidate: String?): Boolean {
        if (expected == null || candidate == null) return false
        if (expected.length != candidate.length) return false
        return MessageDigest.isEqual(
            expected.toByteArray(Charsets.US_ASCII),
            candidate.toByteArray(Charsets.US_ASCII),
        )
    }

    /**
     * The WebView user agent for [origin]. The extra token is added only on a
     * canonical origin, and this is the one place the user agent is built, so
     * switching servers recomputes it instead of leaving a stale token behind.
     */
    fun userAgent(base: String, versionName: String, origin: String): String {
        val withApp = "$base RentularApp/$versionName"
        return if (ServerUrl.isCanonical(origin)) "$withApp $UA_TOKEN" else withApp
    }

    /**
     * The provider to hand off, or null when [url] is not the sentinel link on
     * a canonical origin. The canonical gate comes first so a page served by a
     * self-hosted install can never make the app open a browser tab (D-13).
     */
    fun handoffProvider(origin: String, url: String): String? {
        if (!ServerUrl.isCanonical(origin)) return null
        val uri = parse(url) ?: return null
        if (uri.scheme?.lowercase(Locale.ROOT) != "https") return null
        val host = uri.host?.lowercase(Locale.ROOT) ?: return null
        if (host != CANONICAL_DOMAIN && host != "www.$CANONICAL_DOMAIN") return null
        if (uri.port != -1 && uri.port != HTTPS_PORT) return null
        if (uri.path != SENTINEL_PATH) return null

        val provider = uri.rawQuery
            ?.split("&")
            ?.map { it.split("=", limit = 2) }
            ?.firstOrNull { it.size == 2 && it[0] == "provider" }
            ?.get(1)
            ?: return null
        return provider.takeIf { it in PROVIDERS }
    }

    /** Opens the browser leg. Carries the challenge, never the verifier. */
    fun startUrl(provider: String, challenge: String): String =
        ServerUrl.CANONICAL_ORIGIN + START_PATH + "?provider=" + provider + "&challenge=" + challenge

    fun claimUrl(): String = ServerUrl.CANONICAL_ORIGIN + CLAIM_PATH

    /** The verifier goes here, in a body, and into no URL anywhere. */
    fun claimBody(verifier: String): String = "{\"verifier\":\"$verifier\"}"

    /** The code out of a claim response, read with one regex so no JSON library is needed. */
    fun codeFromClaimBody(body: String?): String? {
        if (body == null) return null
        return BODY_CODE.find(body)?.groupValues?.get(1)
    }

    fun exchangeUrl(): String = ServerUrl.CANONICAL_ORIGIN + EXCHANGE_PATH

    fun exchangeBody(code: String, verifier: String): String = "code=$code&verifier=$verifier"

    /** True only for the one App Link the manifest declares. */
    fun isReturnLink(url: String?): Boolean {
        if (url == null) return false
        val uri = parse(url) ?: return false
        if (uri.scheme?.lowercase(Locale.ROOT) != "https") return false
        if (uri.host?.lowercase(Locale.ROOT) != RETURN_HOST) return false
        if (uri.port != -1 && uri.port != HTTPS_PORT) return false
        return uri.path == RETURN_PATH
    }

    /**
     * The code out of the App Link's fragment, or null when the link is not
     * ours. A code in the query string is ignored deliberately: a fragment is
     * never sent to the server and never lands in an access log.
     */
    fun codeFromReturnLink(url: String?): String? {
        if (url == null || !isReturnLink(url)) return null
        val fragment = parse(url)?.rawFragment ?: return null
        return FRAGMENT_CODE.find(fragment)?.groupValues?.get(1)
    }

    /** False once the window has passed, and false for a clock that went backwards. */
    fun isPendingFresh(startedAtMs: Long, nowMs: Long): Boolean {
        val age = nowMs - startedAtMs
        return age >= 0 && age < PENDING_TTL_MS
    }

    private fun parse(value: String): URI? = try {
        URI(value)
    } catch (e: URISyntaxException) {
        null
    }

    private fun ByteArray.toHex(): String {
        val out = StringBuilder(size * 2)
        for (b in this) {
            val v = b.toInt() and 0xff
            out.append(HEX_DIGITS[v ushr 4]).append(HEX_DIGITS[v and 0x0f])
        }
        return out.toString()
    }
}
