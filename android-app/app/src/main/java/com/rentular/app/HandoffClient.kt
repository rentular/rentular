package com.rentular.app

import android.os.Handler
import android.os.Looper
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/** What one call to the claim endpoint came back with. */
sealed class ClaimResult {
    /** A code was minted for this device's verifier and is ready to exchange. */
    data class Code(val code: String) : ClaimResult()

    /** Nothing yet. The browser leg may still be running; keep polling. */
    object NotReady : ClaimResult()

    /** The call did not work. Treated exactly like NotReady by the loop. */
    object Failed : ClaimResult()
}

/**
 * Polls /api/app-handoff/claim off the main thread and answers on the main
 * thread, following the shape of [VersionClient].
 *
 * This is the fallback leg of the handoff (D-32). It runs from the moment the
 * browser tab opens, so when the verified App Link cannot deliver the code the
 * sign-in still completes without the user being asked to retry anything. On
 * the normal path every poll returns NotReady and the loop is stopped by the
 * code the link brought in.
 *
 * Nothing here may ever reach a log but an HTTP status or an exception class
 * name. The verifier is a device-held secret (D-23) and the code is a bearer
 * credential for a whole session (D-25). Note that [VersionClient] logs the URL
 * it called; that line must not be copied here, because the claim URL is the
 * one place a secret could slip into logcat by accident.
 */
object HandoffClient {
    private const val TIMEOUT_MS = 8_000
    private const val MAX_BODY_CHARS = 4_096
    private const val TAG = "RentularHandoff"

    private val executor = Executors.newCachedThreadPool()
    private val mainThread = Handler(Looper.getMainLooper())

    /**
     * Bumped whenever a loop is started or stopped, so a response already in
     * flight when the loop was cancelled is recognised and dropped.
     */
    private var generation = 0
    private var polling = false
    private var pendingTick: Runnable? = null

    /** Whether a polling loop is currently running. */
    val isPolling: Boolean
        get() = polling

    /**
     * Starts polling for a code for [verifier]. Any earlier loop is cancelled
     * first. [onCode] is called at most once, on the main thread, and the loop
     * has already stopped by then. The loop also stops on its own once the
     * handoff that started at [startedAtMs] is no longer fresh.
     */
    fun startPolling(verifier: String, startedAtMs: Long, onCode: (String) -> Unit) {
        stop()
        polling = true
        val mine = generation
        attempt(verifier, startedAtMs, mine, onCode)
    }

    /** Runs the next attempt right away instead of waiting for the current tick. */
    fun pollNow() {
        val tick = pendingTick ?: return
        mainThread.removeCallbacks(tick)
        pendingTick = null
        tick.run()
    }

    /** Cancels the loop. Safe to call when none is running. */
    fun stop() {
        pendingTick?.let { mainThread.removeCallbacks(it) }
        pendingTick = null
        polling = false
        generation++
    }

    private fun attempt(verifier: String, startedAtMs: Long, mine: Int, onCode: (String) -> Unit) {
        executor.execute {
            val result = claimBlocking(verifier)
            mainThread.post {
                if (mine != generation || !polling) return@post
                when (result) {
                    is ClaimResult.Code -> {
                        stop()
                        onCode(result.code)
                    }
                    ClaimResult.NotReady, ClaimResult.Failed -> {
                        if (!Handoff.isPendingFresh(startedAtMs, System.currentTimeMillis())) {
                            stop()
                            return@post
                        }
                        val tick = Runnable {
                            if (mine != generation || !polling) return@Runnable
                            pendingTick = null
                            attempt(verifier, startedAtMs, mine, onCode)
                        }
                        pendingTick = tick
                        mainThread.postDelayed(tick, Handoff.POLL_INTERVAL_MS)
                    }
                }
            }
        }
    }

    /**
     * One claim attempt, blocking. The verifier travels in the POST body and in
     * no URL anywhere.
     */
    fun claimBlocking(verifier: String): ClaimResult {
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL(Handoff.claimUrl()).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = TIMEOUT_MS
                readTimeout = TIMEOUT_MS
                useCaches = false
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Accept", "application/json")
            }
            connection.outputStream.use { it.write(Handoff.claimBody(verifier).toByteArray(Charsets.UTF_8)) }
            when (val status = connection.responseCode) {
                200 -> {
                    val code = Handoff.codeFromClaimBody(readBody(connection))
                    if (code == null) ClaimResult.Failed else ClaimResult.Code(code)
                }
                // Nothing minted yet, the row is gone, or we asked too often.
                204, 404, 429 -> ClaimResult.NotReady
                else -> {
                    android.util.Log.i(TAG, "Claim answered HTTP $status")
                    ClaimResult.Failed
                }
            }
        } catch (e: IOException) {
            android.util.Log.i(TAG, "Claim failed: ${e.javaClass.simpleName}")
            ClaimResult.Failed
        } catch (e: RuntimeException) {
            android.util.Log.i(TAG, "Claim failed: ${e.javaClass.simpleName}")
            ClaimResult.Failed
        } finally {
            connection?.disconnect()
        }
    }

    private fun readBody(connection: HttpURLConnection): String =
        connection.inputStream.bufferedReader().use { reader ->
            val buffer = CharArray(MAX_BODY_CHARS)
            val builder = StringBuilder()
            while (builder.length < MAX_BODY_CHARS) {
                val read = reader.read(buffer, 0, MAX_BODY_CHARS - builder.length)
                if (read < 0) break
                builder.append(buffer, 0, read)
            }
            builder.toString()
        }
}
