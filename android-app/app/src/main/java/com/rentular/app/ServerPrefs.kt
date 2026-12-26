package com.rentular.app

import android.content.Context
import android.content.SharedPreferences
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebViewDatabase

/** Remembers which Rentular server the user chose. */
object ServerPrefs {
    private const val FILE = "rentular"
    private const val KEY_ORIGIN = "server_origin"
    private const val KEY_CLEAR_WEBVIEW = "clear_webview_pending"
    private const val KEY_HANDOFF_VERIFIER = "handoff_verifier"
    private const val KEY_HANDOFF_PROVIDER = "handoff_provider"
    private const val KEY_HANDOFF_STARTED_AT = "handoff_started_at"
    private const val KEY_HANDOFF_RETURN_TOKEN = "handoff_return_token"

    private fun prefs(context: Context): SharedPreferences =
        context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    /** The chosen origin, or null when the user has not picked a server yet. */
    fun origin(context: Context): String? = prefs(context).getString(KEY_ORIGIN, null)

    fun setOrigin(context: Context, origin: String) {
        prefs(context).edit().putString(KEY_ORIGIN, origin).apply()
    }

    fun clear(context: Context) {
        prefs(context).edit().remove(KEY_ORIGIN).apply()
        clearPendingHandoff(context)
    }

    /**
     * Stores a new server. When it differs from the current one, everything the
     * WebView kept for the old server is wiped first, so no login or page data
     * leaks from one server to the other. Before this setting existed the app
     * always used rentular.com, so a first choice of rentular.com keeps the
     * existing login.
     */
    fun switchTo(context: Context, origin: String) {
        val previous = origin(context) ?: ServerUrl.CANONICAL_ORIGIN
        if (previous != origin) {
            clearWebData(context)
            // A verifier was minted against the old origin and means nothing on
            // the new one, so a handoff never survives a server change.
            clearPendingHandoff(context)
        }
        setOrigin(context, origin)
    }

    /**
     * Removes cookies, web storage and saved form data. The WebView cache and
     * history belong to a WebView instance, so MainActivity clears those on its
     * next load (see [consumeWebViewClear]).
     */
    fun clearWebData(context: Context) {
        CookieManager.getInstance().apply {
            removeAllCookies(null)
            flush()
        }
        WebStorage.getInstance().deleteAllData()
        WebViewDatabase.getInstance(context.applicationContext).apply {
            @Suppress("DEPRECATION")
            clearFormData()
            clearHttpAuthUsernamePassword()
        }
        prefs(context).edit().putBoolean(KEY_CLEAR_WEBVIEW, true).apply()
    }

    /** True once after [clearWebData]; the caller then clears cache and history. */
    fun consumeWebViewClear(context: Context): Boolean {
        val p = prefs(context)
        if (!p.getBoolean(KEY_CLEAR_WEBVIEW, false)) return false
        p.edit().remove(KEY_CLEAR_WEBVIEW).apply()
        return true
    }

    /**
     * Remembers the handoff the browser leg is running, so a code that arrives
     * in a brand new process still finds its verifier (research F10). This is
     * the only place on disk the verifier ever lives, in the app's private
     * preferences (D-23). Writing a second handoff overwrites the first, so at
     * most one is ever pending and an orphaned code simply expires (F12).
     */
    fun savePendingHandoff(context: Context, pending: Handoff.Pending) {
        prefs(context).edit()
            .putString(KEY_HANDOFF_VERIFIER, pending.verifier)
            .putString(KEY_HANDOFF_PROVIDER, pending.provider)
            .putLong(KEY_HANDOFF_STARTED_AT, pending.startedAtMs)
            .apply()
    }

    /**
     * The pending handoff, or null when there is none or when what is stored no
     * longer makes sense. Freshness is the caller's check, because an expired
     * handoff still needs clearing.
     */
    fun pendingHandoff(context: Context): Handoff.Pending? {
        val p = prefs(context)
        val verifier = p.getString(KEY_HANDOFF_VERIFIER, null) ?: return null
        if (!Handoff.isHex64(verifier)) return null
        val provider = p.getString(KEY_HANDOFF_PROVIDER, null) ?: return null
        if (provider !in Handoff.PROVIDERS) return null
        return Handoff.Pending(verifier, provider, p.getLong(KEY_HANDOFF_STARTED_AT, 0L))
    }

    /**
     * Mints the token that authenticates the return intent and stores it beside
     * the pending handoff, returning it to nobody: only this app can read it
     * back. Called once per handoff, from startHandoff.
     */
    fun armReturnToken(context: Context) {
        prefs(context).edit()
            .putString(KEY_HANDOFF_RETURN_TOKEN, Handoff.newReturnToken())
            .apply()
    }

    /** The armed token, for HandoffActivity to put on the intent it forwards. */
    fun returnToken(context: Context): String? =
        prefs(context).getString(KEY_HANDOFF_RETURN_TOKEN, null)

    /**
     * True when [candidate] is the armed token, which is then spent: a second
     * intent carrying the same token is refused, so a forged replay of a real
     * one buys nothing either (WR-03).
     */
    fun consumeReturnToken(context: Context, candidate: String?): Boolean {
        val matched = Handoff.tokensMatch(returnToken(context), candidate)
        prefs(context).edit().remove(KEY_HANDOFF_RETURN_TOKEN).apply()
        return matched
    }

    fun clearPendingHandoff(context: Context) {
        prefs(context).edit()
            .remove(KEY_HANDOFF_VERIFIER)
            .remove(KEY_HANDOFF_PROVIDER)
            .remove(KEY_HANDOFF_STARTED_AT)
            .remove(KEY_HANDOFF_RETURN_TOKEN)
            .apply()
    }
}
