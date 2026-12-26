package com.rentular.app

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.util.Log

/**
 * Receives the verified App Link that ends a social sign-in and hands the code
 * to [MainActivity]. No layout and no UI: Theme.NoDisplay, noHistory and
 * excludeFromRecents, so the user only ever sees the app come forward.
 *
 * This is the normal path of the handoff (D-32). Because Android verified the
 * link against assetlinks.json, the code reaches this app and no other, which
 * is what removes the confirm tap and the lure the claim leg has to defend
 * against (D-31).
 *
 * Two rules this file keeps. A code is forwarded only while the app itself
 * holds a fresh pending handoff, so a link someone sent the user does nothing
 * but bring the app forward (research F11). And neither the link, its fragment
 * nor the code is ever logged: the log line carries two booleans and nothing
 * else.
 */
class HandoffActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val link = intent?.dataString
        val matched = Handoff.isReturnLink(link)
        val received = Handoff.codeFromReturnLink(link)
        val hasCode = received != null
        // Two booleans only. codePresent is how plan 13-11 measures whether the
        // App Link intent still carries the URL fragment on a real device.
        Log.i(TAG, "App Link return, matched=$matched, codePresent=$hasCode")

        val pending = ServerPrefs.pendingHandoff(this)
        val forward = if (
            received != null &&
            pending != null &&
            Handoff.isPendingFresh(pending.startedAtMs, System.currentTimeMillis())
        ) {
            received
        } else {
            null
        }

        // Explicit, so the code never leaves this app's own process. CLEAR_TOP
        // is what takes the browser tab off the task above MainActivity.
        val next = Intent(this, MainActivity::class.java)
        if (matched) next.action = MainActivity.ACTION_HANDOFF_RETURN
        next.flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        if (forward != null) {
            next.putExtra(MainActivity.EXTRA_HANDOFF_CODE, forward)
            // Proves to MainActivity that this intent is ours and not another
            // app's forgery (WR-03). Read from private preferences, which only
            // this app can open.
            next.putExtra(MainActivity.EXTRA_HANDOFF_TOKEN, ServerPrefs.returnToken(this))
        }
        startActivity(next)

        // Theme.NoDisplay requires finishing before onCreate returns.
        finish()
    }

    private companion object {
        const val TAG = "RentularHandoff"
    }
}
