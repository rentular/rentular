package com.rentular.app

import java.security.SecureRandom
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HandoffTest {

    private val canonical = ServerUrl.CANONICAL_ORIGIN
    private val selfHosted = "https://huur.example.be"

    // The shared vector. Plan 13-01 asserts the same two strings in TypeScript,
    // which is what proves both sides compute one challenge for one verifier.
    private val vectorVerifier = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    private val vectorChallenge = "a8ae6e6ee929abea3afcfc5258c8ccd6f85273e0d4626d26c7279f3250f77c8e"

    private val code = "0a1b2c3d".repeat(8)

    @Test
    fun newVerifierIsSixtyFourLowercaseHexCharacters() {
        val verifier = Handoff.newVerifier()
        assertEquals(64, verifier.length)
        assertTrue(verifier, Regex("^[0-9a-f]{64}$").matches(verifier))
    }

    @Test
    fun twoVerifiersDiffer() {
        assertNotEquals(Handoff.newVerifier(), Handoff.newVerifier())
    }

    @Test
    fun newVerifierUsesTheSecureRandomItIsGiven() {
        assertTrue(Handoff.isHex64(Handoff.newVerifier(SecureRandom())))
    }

    @Test
    fun challengeForMatchesTheCrossLanguageVector() {
        assertEquals(vectorChallenge, Handoff.challengeFor(vectorVerifier))
    }

    @Test
    fun challengeForHashesTheVerifierStringAndNotItsDecodedBytes() {
        assertEquals(
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            Handoff.challengeFor("abc")
        )
    }

    @Test
    fun isHex64AcceptsOnlySixtyFourLowercaseHexCharacters() {
        assertTrue(Handoff.isHex64(vectorVerifier))
        assertFalse(Handoff.isHex64(null))
        assertFalse(Handoff.isHex64(""))
        assertFalse(Handoff.isHex64(vectorVerifier.dropLast(1)))
        assertFalse(Handoff.isHex64(vectorVerifier + "a"))
        assertFalse(Handoff.isHex64(vectorVerifier.uppercase()))
        assertFalse(Handoff.isHex64("g".repeat(64)))
    }

    @Test
    fun userAgentAddsTheAppLinksTokenOnTheCanonicalOrigin() {
        assertEquals(
            "Mozilla/5.0 X RentularApp/2.0 RentularAppLinks/1",
            Handoff.userAgent("Mozilla/5.0 X", "2.0", "https://www.rentular.com")
        )
    }

    @Test
    fun userAgentAddsTheTokenOnTheBareCanonicalDomainToo() {
        val ua = Handoff.userAgent("Mozilla/5.0 X", "2.0", "https://rentular.com")
        assertTrue(ua, ua.endsWith(" ${Handoff.UA_TOKEN}"))
    }

    @Test
    fun userAgentOmitsTheTokenOnASelfHostedOrigin() {
        val ua = Handoff.userAgent("Mozilla/5.0 X", "2.0", selfHosted)
        assertEquals("Mozilla/5.0 X RentularApp/2.0", ua)
        assertFalse(ua, ua.contains("RentularAppLinks"))
    }

    @Test
    fun userAgentIsRecomputedFromTheOriginAfterAServerSwitch() {
        val base = "Mozilla/5.0 X"
        val first = Handoff.userAgent(base, "2.0", canonical)
        val second = Handoff.userAgent(base, "2.0", selfHosted)
        assertTrue(first, first.contains(Handoff.UA_TOKEN))
        assertFalse(second, second.contains(Handoff.UA_TOKEN))
    }

    @Test
    fun handoffProviderRecognisesTheThreeProviders() {
        for (provider in listOf("google", "facebook", "twitter")) {
            assertEquals(
                provider,
                Handoff.handoffProvider(canonical, "$canonical/app/social-signin?provider=$provider")
            )
        }
    }

    @Test
    fun handoffProviderReturnsNullOnASelfHostedOrigin() {
        assertNull(
            Handoff.handoffProvider(selfHosted, "$selfHosted/app/social-signin?provider=google")
        )
    }

    @Test
    fun handoffProviderReturnsNullForAnythingButTheSentinel() {
        val urls = listOf(
            "$canonical/app/social-signin?provider=github",
            "$canonical/app/social-signin",
            "$canonical/app/social-signin?provider=",
            "$canonical/app/social-signin/extra?provider=google",
            "$canonical/login?provider=google",
            "http://www.rentular.com/app/social-signin?provider=google",
            "https://evil.example.be/app/social-signin?provider=google",
            "not a url"
        )
        for (url in urls) {
            assertNull(url, Handoff.handoffProvider(canonical, url))
        }
    }

    @Test
    fun handoffProviderAcceptsTheBareCanonicalDomain() {
        assertEquals(
            "google",
            Handoff.handoffProvider(canonical, "https://rentular.com/app/social-signin?provider=google")
        )
    }

    @Test
    fun startUrlCarriesTheProviderAndTheChallenge() {
        assertEquals(
            "https://www.rentular.com/api/app-handoff/start?provider=google&challenge=$vectorChallenge",
            Handoff.startUrl("google", vectorChallenge)
        )
    }

    @Test
    fun claimAndExchangeUrlsHaveNoQueryString() {
        assertEquals("https://www.rentular.com/api/app-handoff/claim", Handoff.claimUrl())
        assertEquals("https://www.rentular.com/api/app-handoff/exchange", Handoff.exchangeUrl())
        assertFalse(Handoff.claimUrl().contains("?"))
        assertFalse(Handoff.exchangeUrl().contains("?"))
    }

    @Test
    fun claimBodyIsJsonWithOnlyTheVerifier() {
        assertEquals("{\"verifier\":\"$vectorVerifier\"}", Handoff.claimBody(vectorVerifier))
    }

    @Test
    fun exchangeBodyIsFormEncodedWithCodeThenVerifier() {
        assertEquals("code=$code&verifier=$vectorVerifier", Handoff.exchangeBody(code, vectorVerifier))
    }

    @Test
    fun codeFromClaimBodyReadsTheCode() {
        assertEquals(code, Handoff.codeFromClaimBody("{\"code\":\"$code\"}"))
        assertEquals(code, Handoff.codeFromClaimBody("{ \"code\" : \"$code\" }"))
        assertEquals(code, Handoff.codeFromClaimBody("{\n  \"code\": \"$code\"\n}"))
    }

    @Test
    fun codeFromClaimBodyRejectsAnythingElse() {
        assertNull(Handoff.codeFromClaimBody(null))
        assertNull(Handoff.codeFromClaimBody(""))
        assertNull(Handoff.codeFromClaimBody("{\"code\":\"${code.dropLast(1)}\"}"))
        assertNull(Handoff.codeFromClaimBody("{\"code\":\"${code.uppercase()}\"}"))
        assertNull(Handoff.codeFromClaimBody("{\"status\":\"pending\"}"))
    }

    @Test
    fun isReturnLinkMatchesOnlyTheVerifiedAppLink() {
        assertTrue(Handoff.isReturnLink("https://www.rentular.com/app/auth/handoff"))
        assertTrue(Handoff.isReturnLink("https://www.rentular.com/app/auth/handoff?x=1"))
        assertTrue(Handoff.isReturnLink("https://www.rentular.com/app/auth/handoff#c=$code"))
        assertFalse(Handoff.isReturnLink("https://rentular.com/app/auth/handoff"))
        assertFalse(Handoff.isReturnLink("https://evil.example.be/app/auth/handoff"))
        assertFalse(Handoff.isReturnLink("http://www.rentular.com/app/auth/handoff"))
        assertFalse(Handoff.isReturnLink("https://www.rentular.com/app/auth/handoff/x"))
        assertFalse(Handoff.isReturnLink(null))
    }

    @Test
    fun codeFromReturnLinkReadsTheFragment() {
        assertEquals(
            code,
            Handoff.codeFromReturnLink("https://www.rentular.com/app/auth/handoff#c=$code")
        )
    }

    @Test
    fun codeFromReturnLinkIgnoresTheQueryStringAndEverythingMalformed() {
        val urls = listOf(
            "https://www.rentular.com/app/auth/handoff",
            "https://www.rentular.com/app/auth/handoff#c=${code.dropLast(1)}",
            "https://www.rentular.com/app/auth/handoff#c=${code.uppercase()}",
            "https://www.rentular.com/app/auth/handoff#x=$code",
            "https://www.rentular.com/app/auth/handoff?c=$code",
            "https://rentular.com/app/auth/handoff#c=$code",
            "https://evil.example.be/app/auth/handoff#c=$code",
            "http://www.rentular.com/app/auth/handoff#c=$code",
            "https://www.rentular.com/other#c=$code"
        )
        for (url in urls) {
            assertNull(url, Handoff.codeFromReturnLink(url))
        }
        assertNull(Handoff.codeFromReturnLink(null))
    }

    @Test
    fun isPendingFreshUsesATenMinuteWindowAndRejectsABackwardsClock() {
        val started = 1_700_000_000_000L
        assertEquals(600_000L, Handoff.PENDING_TTL_MS)
        assertTrue(Handoff.isPendingFresh(started, started))
        assertTrue(Handoff.isPendingFresh(started, started + 599_999))
        assertFalse(Handoff.isPendingFresh(started, started + 600_000))
        assertFalse(Handoff.isPendingFresh(started, started - 1))
    }

    @Test
    fun pendingHoldsTheVerifierProviderAndStartTime() {
        val pending = Handoff.Pending(vectorVerifier, "google", 1_700_000_000_000L)
        assertEquals(vectorVerifier, pending.verifier)
        assertEquals("google", pending.provider)
        assertEquals(1_700_000_000_000L, pending.startedAtMs)
        assertTrue(Handoff.POLL_INTERVAL_MS in 1..Handoff.PENDING_TTL_MS)
    }

    @Test
    fun exchangeAndClaimUrlsCarryNoSecret() {
        val verifier = Handoff.newVerifier()
        assertFalse(Handoff.claimUrl().contains(verifier))
        assertFalse(Handoff.exchangeUrl().contains(verifier))
        assertFalse(Handoff.startUrl("google", Handoff.challengeFor(verifier)).contains(verifier))
    }

    @Test
    fun pairingCodeMatchesTheSharedVector() {
        // Pinned against pairingCodeFor in packages/shared/src/appHandoff.ts.
        // The API suite asserts the same three values, so a change to the
        // domain separator or the length on either side fails on both.
        val challenge = Handoff.challengeFor(vectorVerifier)
        assertEquals(vectorChallenge, challenge)
        assertEquals("8D02", Handoff.pairingCodeFor(challenge))
        assertEquals(4, Handoff.PAIRING_CODE_LENGTH)
    }

    @Test
    fun pairingCodeIsUppercaseHexAndNotASliceOfTheChallenge() {
        val challenge = Handoff.challengeFor(Handoff.newVerifier())
        val code = Handoff.pairingCodeFor(challenge)
        assertEquals(Handoff.PAIRING_CODE_LENGTH, code.length)
        assertTrue(code.all { it in "0123456789ABCDEF" })
        // Domain separated, so reading the code tells nobody the challenge.
        assertFalse(challenge.startsWith(code.lowercase()))
    }

    @Test
    fun everyChallengeGetsItsOwnPairingCode() {
        // Not a uniqueness claim, 4 hex characters cannot carry one. What this
        // pins is that the code tracks the challenge rather than being fixed,
        // which is the whole mechanism: the attacker's challenge and the
        // device's challenge must disagree.
        val codes = (1..32).map { Handoff.pairingCodeFor(Handoff.challengeFor(Handoff.newVerifier())) }
        assertTrue(codes.toSet().size > 1)
    }

    @Test
    fun returnTokenIsAFreshHex64EachTime() {
        val first = Handoff.newReturnToken()
        val second = Handoff.newReturnToken()
        assertTrue(Handoff.isHex64(first))
        assertTrue(Handoff.isHex64(second))
        assertFalse(first == second)
    }

    @Test
    fun tokensMatchOnlyTheExactToken() {
        val token = Handoff.newReturnToken()
        assertTrue(Handoff.tokensMatch(token, token))
        assertTrue(Handoff.tokensMatch(token, String(token.toCharArray())))

        // What a forging app can actually supply: nothing, or a guess.
        assertFalse(Handoff.tokensMatch(token, null))
        assertFalse(Handoff.tokensMatch(null, token))
        assertFalse(Handoff.tokensMatch(null, null))
        assertFalse(Handoff.tokensMatch(token, Handoff.newReturnToken()))

        // A prefix, a suffix and a single flipped character are all refused,
        // including the length-equal case the length check does not cover.
        assertFalse(Handoff.tokensMatch(token, token.dropLast(1)))
        assertFalse(Handoff.tokensMatch(token, token + "0"))
        val flipped = (if (token[0] == 'a') "b" else "a") + token.substring(1)
        assertEquals(token.length, flipped.length)
        assertFalse(Handoff.tokensMatch(token, flipped))
    }
}
