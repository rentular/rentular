package com.rentular.app

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.view.View
import android.webkit.CookieManager
import android.webkit.DownloadListener
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.browser.customtabs.CustomTabsIntent
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout

/**
 * Rentular Android app: a full-screen WebView around the Rentular web app, on
 * rentular.com or on a self-hosted server chosen in [ServerSetupActivity].
 *
 * Before anything loads, the version gate checks that this app and the server
 * are both on the latest release (see [VersionGate.decide]). Cookies persist, so
 * the user signs in once and stays logged in.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var swipe: SwipeRefreshLayout
    private lateinit var gatePanel: View
    private lateinit var gateTitle: TextView
    private lateinit var gateMessage: TextView
    private lateinit var gateProgress: ProgressBar
    private lateinit var gatePrimary: Button
    private lateinit var gateChangeServer: Button

    private var filePathCallback: ValueCallback<Array<Uri>>? = null

    /** The server the WebView belongs to, for example https://www.rentular.com. */
    private lateinit var origin: String

    /** The WebView's own user agent, before this app adds its tokens to it. */
    private lateinit var baseUserAgent: String

    /**
     * A finished handoff waiting for the WebView to be ready for it, as code and
     * verifier. In memory only: this pair is never written to an Intent, a
     * Bundle, the saved instance state or SharedPreferences (D-23, D-25).
     */
    private var pendingExchange: Pair<String, String>? = null

    private var gateRunning = false
    private var gateAllowed = false

    /** Whether the gate panel is currently showing the pairing code. */
    private var pairingShown = false
    private var lastGateOkAt = 0L

    /** Whether the WebView has loaded the server since the gate last opened. */
    private var webLoaded = false
    private var pendingWebState: Bundle? = null

    /** Set after a server switch, so the old server's pages leave the back stack. */
    private var clearHistoryOnNextPage = false

    // When the page last finished loading. Used to reload stale content after the
    // app has been in the background for a while, so figures are never too old.
    private var lastLoadedAt: Long = 0L

    private val fileChooser: ActivityResultLauncher<Intent> =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val cb = filePathCallback
            filePathCallback = null
            if (cb == null) return@registerForActivityResult
            val uris: Array<Uri>? = if (result.resultCode == RESULT_OK) {
                val data = result.data
                when {
                    data?.clipData != null ->
                        Array(data.clipData!!.itemCount) { i -> data.clipData!!.getItemAt(i).uri }
                    data?.data != null -> arrayOf(data.data!!)
                    else -> null
                }
            } else {
                null
            }
            cb.onReceiveValue(uris ?: arrayOf())
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (intent?.action == ACTION_CHANGE_SERVER) {
            openServerSetup()
            finish()
            return
        }
        val stored = ServerPrefs.origin(this)
        if (stored == null) {
            openServerSetup()
            finish()
            return
        }
        origin = stored

        setContentView(R.layout.activity_main)
        applyEdgeToEdge(findViewById(R.id.main_root))

        swipe = findViewById(R.id.swipe)
        webView = findViewById(R.id.webview)
        gatePanel = findViewById(R.id.gate_panel)
        gateTitle = findViewById(R.id.gate_title)
        gateMessage = findViewById(R.id.gate_message)
        gateProgress = findViewById(R.id.gate_progress)
        gatePrimary = findViewById(R.id.gate_primary)
        gateChangeServer = findViewById(R.id.gate_change_server)
        gateChangeServer.setOnClickListener { openServerSetup() }

        // Persistent cookies: keep the user signed in across app restarts.
        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(webView, true)
        }

        baseUserAgent = webView.settings.userAgentString

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            javaScriptCanOpenWindowsAutomatically = true
            loadWithOverviewMode = true
            useWideViewPort = true
            setSupportMultipleWindows(false)
            mediaPlaybackRequiresUserGesture = false
            // Honour the server's cache headers (short for live data), and never
            // fall back to the cache when the network is available, so the app
            // shows current figures rather than a stale snapshot.
            cacheMode = WebSettings.LOAD_DEFAULT
        }
        applyUserAgent()

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val url = request.url
                val scheme = url.scheme ?: ""
                if (scheme == "mailto" || scheme == "tel" || scheme == "intent" || scheme == "sms") {
                    runCatching { startActivity(Intent(Intent.ACTION_VIEW, url)) }
                    return true
                }
                // A social sign-in belongs in a browser tab, never in the
                // WebView, which Google refuses to sign in (D-01.1, D-04). On a
                // self-hosted origin this returns null and nothing changes.
                val provider = Handoff.handoffProvider(origin, url.toString())
                if (provider != null) {
                    startHandoff(provider)
                    return true
                }
                // Keep the chosen server inside the app; send everything else to
                // the phone's browser.
                return if (ServerUrl.isInApp(origin, url.toString())) {
                    false
                } else {
                    runCatching { startActivity(Intent(Intent.ACTION_VIEW, url)) }
                    true
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                swipe.isRefreshing = false
                if (clearHistoryOnNextPage && url != null && url != "about:blank") {
                    clearHistoryOnNextPage = false
                    webView.clearHistory()
                }
                lastLoadedAt = System.currentTimeMillis()
                CookieManager.getInstance().flush()
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView?,
                callback: ValueCallback<Array<Uri>>?,
                params: FileChooserParams?
            ): Boolean {
                filePathCallback?.onReceiveValue(null)
                filePathCallback = callback
                val intent = params?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                    type = "*/*"
                    addCategory(Intent.CATEGORY_OPENABLE)
                }
                return try {
                    fileChooser.launch(intent)
                    true
                } catch (e: Exception) {
                    filePathCallback = null
                    false
                }
            }
        }

        // Downloads (PDF reports, exports) go through the system download manager.
        // The session cookie is only attached for files on the chosen server.
        webView.setDownloadListener(DownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            val request = DownloadManager.Request(Uri.parse(url)).apply {
                setMimeType(mimeType)
                if (ServerUrl.isInApp(origin, url)) {
                    CookieManager.getInstance().getCookie(url)?.let { addRequestHeader("cookie", it) }
                }
                addRequestHeader("User-Agent", userAgent)
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                val name = URLUtil.guessFileName(url, contentDisposition, mimeType)
                setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
            }
            (getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager).enqueue(request)
        })

        swipe.setOnRefreshListener { webView.reload() }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (gateAllowed && webView.canGoBack()) {
                    webView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })

        // Only restore pages that belong to the current server.
        if (savedInstanceState?.getString(STATE_ORIGIN) == origin) {
            pendingWebState = savedInstanceState
        }

        runGate(keepWebVisible = false)

        val launchIntent = intent
        if (launchIntent != null && launchIntent.action == ACTION_HANDOFF_RETURN) {
            // The link arrived while no MainActivity existed, after the process
            // was killed with the tab open. The exchange runs once the gate opens.
            handleHandoffReturn(launchIntent)
        } else {
            // Finish a handoff that was still running when the process died
            // (research F10).
            resumeHandoff()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.action == ACTION_CHANGE_SERVER) {
            openServerSetup()
            return
        }
        // Both handoff intents return early, so a server-change check cannot
        // race the exchange that is about to run.
        if (intent.action == ACTION_HANDOFF_RETURN) {
            handleHandoffReturn(intent)
            return
        }
        if (intent.action == ACTION_HANDOFF_FOREGROUND) return
        reloadIfServerChanged()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (::webView.isInitialized && webLoaded) {
            outState.putString(STATE_ORIGIN, origin)
            webView.saveState(outState)
        }
    }

    override fun onResume() {
        super.onResume()
        if (!::webView.isInitialized) return
        if (reloadIfServerChanged()) return
        resumeHandoff()

        // The user has just come back from the browser, which on the fallback
        // leg is because the confirm page asked them for the pairing code.
        if (updatePairingPanel()) return

        if (gateRunning) return

        val now = System.currentTimeMillis()
        when {
            // A blocking screen: check again, the user may have fixed it.
            !gateAllowed -> runGate(keepWebVisible = false)
            now - lastGateOkAt > GATE_RECHECK_MS -> runGate(keepWebVisible = true)
            else -> reloadIfStale()
        }
    }

    override fun onPause() {
        super.onPause()
        CookieManager.getInstance().flush()
    }

    override fun onDestroy() {
        HandoffClient.stop()
        super.onDestroy()
    }

    /** Switches to a newly chosen server. Returns true when the server changed. */
    private fun reloadIfServerChanged(): Boolean {
        if (!::webView.isInitialized) return false
        val stored = ServerPrefs.origin(this) ?: return false
        if (stored == origin) return false
        origin = stored
        // The user agent carries a token that depends on the origin, so it has
        // to be rebuilt here as well. Without this the old server's token
        // survives the switch and the login page shows the wrong buttons.
        applyUserAgent()
        webLoaded = false
        pendingWebState = null
        gateAllowed = false
        webView.stopLoading()
        webView.loadUrl("about:blank")
        runGate(keepWebVisible = false)
        return true
    }

    /**
     * Builds the WebView user agent for the server in use. The only place it is
     * built, so a server switch recomputes the whole thing instead of leaving
     * the previous server's token behind (see [Handoff.userAgent]).
     */
    private fun applyUserAgent() {
        webView.settings.userAgentString =
            Handoff.userAgent(baseUserAgent, BuildConfig.VERSION_NAME, origin)
    }

    /**
     * Opens the browser leg of a social sign-in and starts watching for its
     * result. Both happen at once (D-32): the verified App Link is the normal
     * path, and the poll below is what completes the sign-in on a phone where
     * the link cannot deliver, without the user having to retry anything.
     */
    private fun startHandoff(provider: String) {
        if (!ServerUrl.isCanonical(origin)) return

        val verifier = Handoff.newVerifier()
        val startedAtMs = System.currentTimeMillis()
        ServerPrefs.savePendingHandoff(this, Handoff.Pending(verifier, provider, startedAtMs))
        // Authenticates the return intent back from HandoffActivity (WR-03).
        ServerPrefs.armReturnToken(this)

        // Launch first and catch the failure, rather than asking the package
        // manager up front: from Android 11 on that needs a queries element and
        // answers "no browser" on phones that have one (research F1).
        val tab = CustomTabsIntent.Builder().setShowTitle(true).build()
        val launched = runCatching {
            tab.launchUrl(this, Uri.parse(Handoff.startUrl(provider, Handoff.challengeFor(verifier))))
        }.isSuccess
        if (!launched) {
            // No browser at all on this device. Say so once and leave the
            // WebView on the login page with nothing left pending.
            ServerPrefs.clearPendingHandoff(this)
            Toast.makeText(this, R.string.handoff_no_browser, Toast.LENGTH_LONG).show()
            return
        }

        HandoffClient.startPolling(verifier, startedAtMs) { onHandoffCode(it) }

        // Put the code up behind the tab, so it is already there when the user
        // switches back to read it rather than appearing a moment later.
        updatePairingPanel()
    }

    /**
     * Shows or hides the pairing code, and says whether it is up.
     *
     * While a handoff is out, these four characters are what the confirm page
     * asks for, and they are the only thing between a lured link and the
     * session on that leg (CR-01). The user reads them here, which is why this
     * runs every time the app comes forward: that is the moment they switch
     * back from the browser to look.
     *
     * The code is derived, not stored, so it cannot drift from the challenge
     * the server parked. Nothing here is logged.
     *
     * A true return tells onResume to leave the version gate alone for now. A
     * recheck that reopened the web app would pull the code off the screen in
     * the middle of a sign-in.
     */
    private fun updatePairingPanel(): Boolean {
        val pending = ServerPrefs.pendingHandoff(this)
        val fresh = pending != null &&
            Handoff.isPendingFresh(pending.startedAtMs, System.currentTimeMillis())

        // Never over a blocking gate screen: that message has to stay readable,
        // and the sign-in cannot finish behind it anyway.
        if (!fresh || !gateAllowed) {
            if (pairingShown) {
                pairingShown = false
                gatePanel.visibility = View.GONE
                swipe.visibility = View.VISIBLE
            }
            return false
        }

        pairingShown = true
        val code = Handoff.pairingCodeFor(Handoff.challengeFor(pending!!.verifier))
        gatePanel.visibility = View.VISIBLE
        swipe.visibility = View.GONE
        gateTitle.text = getString(R.string.handoff_pairing_title)
        gateMessage.text = getString(R.string.handoff_pairing_message, code)
        gateProgress.visibility = View.VISIBLE
        gatePrimary.text = getString(R.string.handoff_pairing_cancel)
        gatePrimary.setOnClickListener {
            ServerPrefs.clearPendingHandoff(this)
            HandoffClient.stop()
            updatePairingPanel()
        }
        gatePrimary.visibility = View.VISIBLE
        gateChangeServer.visibility = View.GONE
        return true
    }

    /**
     * Where both paths meet, with the code the App Link brought in or the code a
     * poll returned. Whichever arrives first clears the pending handoff, so the
     * second one finds nothing and the two paths can never both exchange.
     */
    private fun onHandoffCode(code: String) {
        val pending = ServerPrefs.pendingHandoff(this) ?: return
        ServerPrefs.clearPendingHandoff(this)
        HandoffClient.stop()
        // Nothing left to pair: take the code off the screen.
        if (::webView.isInitialized) updatePairingPanel()
        // The server was switched while the tab was open.
        if (!ServerUrl.isCanonical(origin)) return

        // Brings the app forward and, while the tab sits in this task, takes the
        // tab off it. If the system declines, the exchange below still runs and
        // the user comes back on their own.
        runCatching {
            startActivity(
                Intent(this, MainActivity::class.java).apply {
                    action = ACTION_HANDOFF_FOREGROUND
                    flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
                }
            )
        }

        postExchange(code, pending.verifier)
    }

    /**
     * Sends the code and the verifier to the server as a POST body, never as a
     * URL (D-25), so neither reaches the WebView history or an access log. When
     * the WebView is not ready yet the pair waits in memory and [openWebApp]
     * sends it as soon as the gate opens.
     */
    private fun postExchange(code: String, verifier: String) {
        if (!gateAllowed || !webLoaded) {
            pendingExchange = code to verifier
            return
        }
        // Keeps the POST out of the back stack, so going back cannot re-post it.
        clearHistoryOnNextPage = true
        webView.postUrl(Handoff.exchangeUrl(), Handoff.exchangeBody(code, verifier).toByteArray(Charsets.UTF_8))
    }

    /**
     * Picks a handoff back up after the app was away: backgrounded, or killed
     * outright while the tab was open (research F2, F10). A handoff that is too
     * old, or one left over from another server, is dropped without a word: a
     * user who cancelled or wandered off asked for nothing (research F4).
     */
    private fun resumeHandoff() {
        val pending = ServerPrefs.pendingHandoff(this) ?: return
        if (!Handoff.isPendingFresh(pending.startedAtMs, System.currentTimeMillis()) ||
            !ServerUrl.isCanonical(origin)
        ) {
            ServerPrefs.clearPendingHandoff(this)
            HandoffClient.stop()
            return
        }
        if (!HandoffClient.isPolling) {
            HandoffClient.startPolling(pending.verifier, pending.startedAtMs) { onHandoffCode(it) }
        }
        HandoffClient.pollNow()
    }

    /**
     * Takes the code [HandoffActivity] forwarded. When the link arrived without
     * one the poll takes over at once, which is the fallback path.
     *
     * The token check is what makes this safe to leave on an exported activity.
     * This activity is exported because a LAUNCHER activity has to be, and an
     * explicit intent ignores intent filters, so any installed app can send
     * ACTION_HANDOFF_RETURN with a hex64 extra. Acting on that would clear the
     * pending handoff and stop the poll, aborting a real sign-in and stranding
     * its code on the server (WR-03). An intent without the armed token falls
     * through to the poll instead, which is where an intent carrying no code at
     * all has always gone, so a forged one now achieves exactly nothing.
     */
    private fun handleHandoffReturn(intent: Intent) {
        val received = intent.getStringExtra(EXTRA_HANDOFF_CODE)
        val token = intent.getStringExtra(EXTRA_HANDOFF_TOKEN)
        // Do not let either linger in the activity's intent.
        intent.removeExtra(EXTRA_HANDOFF_CODE)
        intent.removeExtra(EXTRA_HANDOFF_TOKEN)
        if (
            received != null &&
            Handoff.isHex64(received) &&
            ServerPrefs.consumeReturnToken(this, token)
        ) {
            onHandoffCode(received)
        } else {
            resumeHandoff()
        }
    }

    /**
     * Runs the version gate. With [keepWebVisible] the web app stays on screen
     * while checking and is only covered when the check blocks.
     */
    private fun runGate(keepWebVisible: Boolean) {
        gateRunning = true
        if (!keepWebVisible) showChecking()
        val checkedOrigin = origin
        VersionClient.fetchForGate(checkedOrigin) { canonical, server ->
            if (isFinishing || isDestroyed) return@fetchForGate
            gateRunning = false
            // The server was changed while checking; that change runs its own gate.
            if (checkedOrigin != origin) return@fetchForGate
            render(VersionGate.decide(BuildConfig.VERSION_CODE, canonical, server))
        }
    }

    private fun render(result: GateResult) {
        when (result) {
            GateResult.Allowed -> openWebApp()
            GateResult.UpdateApp -> showBlocked(
                title = getString(R.string.gate_update_title),
                message = getString(R.string.gate_update_message),
                primaryLabel = getString(R.string.gate_update_button),
            ) { openPlayStore() }
            is GateResult.ServerOutdated -> showBlocked(
                title = getString(R.string.gate_server_outdated_title),
                message = if (result.serverVersion == null) {
                    getString(R.string.gate_server_outdated_unknown, result.latest, displayHost())
                } else {
                    getString(R.string.gate_server_outdated_message, result.serverVersion, result.latest, displayHost())
                },
                primaryLabel = getString(R.string.gate_retry),
            ) { runGate(keepWebVisible = false) }
            is GateResult.Offline -> showBlocked(
                title = getString(
                    if (result.target == GateTarget.CANONICAL) R.string.gate_offline_title else R.string.gate_server_down_title
                ),
                message = if (result.target == GateTarget.CANONICAL) {
                    getString(R.string.gate_offline_message)
                } else {
                    getString(R.string.gate_server_down_message, displayHost())
                },
                primaryLabel = getString(R.string.gate_retry),
            ) { runGate(keepWebVisible = false) }
        }
    }

    private fun openWebApp() {
        val wasAllowed = gateAllowed
        gateAllowed = true
        lastGateOkAt = System.currentTimeMillis()
        gatePanel.visibility = View.GONE
        swipe.visibility = View.VISIBLE

        if (!webLoaded && ServerPrefs.consumeWebViewClear(this)) {
            webView.clearCache(true)
            webView.clearHistory()
            clearHistoryOnNextPage = true
        }

        // A handoff that finished before the gate opened completes here, in
        // place of the home page load or the saved-state restore.
        val exchange = pendingExchange
        pendingExchange = null
        if (exchange != null) {
            pendingWebState = null
            webLoaded = true
            postExchange(exchange.first, exchange.second)
            return
        }

        if (!webLoaded) {
            val state = pendingWebState
            pendingWebState = null
            if (state == null || webView.restoreState(state) == null) {
                webView.loadUrl(origin)
            }
            webLoaded = true
        } else if (wasAllowed) {
            reloadIfStale()
        }
    }

    private fun reloadIfStale() {
        // If the app has been in the background long enough that figures could be
        // stale, reload the current page on return. Caching within the window is
        // fine; beyond it, always refresh.
        if (lastLoadedAt != 0L && System.currentTimeMillis() - lastLoadedAt > STALE_AFTER_MS) {
            webView.reload()
        }
    }

    private fun showChecking() {
        gatePanel.visibility = View.VISIBLE
        swipe.visibility = View.GONE
        gateTitle.text = getString(R.string.gate_checking_title)
        gateMessage.text = getString(R.string.gate_checking_message, displayHost())
        gateProgress.visibility = View.VISIBLE
        gatePrimary.visibility = View.GONE
        gateChangeServer.visibility = View.GONE
    }

    private fun showBlocked(title: String, message: String, primaryLabel: String, onPrimary: () -> Unit) {
        gateAllowed = false
        gatePanel.visibility = View.VISIBLE
        swipe.visibility = View.GONE
        gateTitle.text = title
        gateMessage.text = message
        gateProgress.visibility = View.GONE
        gatePrimary.text = primaryLabel
        gatePrimary.setOnClickListener { onPrimary() }
        gatePrimary.visibility = View.VISIBLE
        gateChangeServer.visibility = View.VISIBLE
    }

    private fun openPlayStore() {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$packageName")))
        } catch (e: ActivityNotFoundException) {
            runCatching {
                startActivity(
                    Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=$packageName"))
                )
            }
        }
    }

    private fun openServerSetup() {
        startActivity(Intent(this, ServerSetupActivity::class.java))
    }

    private fun displayHost(): String = ServerSetupActivity.displayHost(origin)

    companion object {
        const val ACTION_CHANGE_SERVER = "com.rentular.app.CHANGE_SERVER"

        /** [HandoffActivity] forwarding a verified App Link, with or without a code. */
        const val ACTION_HANDOFF_RETURN = "com.rentular.app.HANDOFF_RETURN"

        /** This activity bringing itself forward to clear the browser tab. */
        const val ACTION_HANDOFF_FOREGROUND = "com.rentular.app.HANDOFF_FOREGROUND"

        /**
         * Carries the handoff code inside this app's own process and nowhere
         * else.
         */
        const val EXTRA_HANDOFF_CODE = "com.rentular.app.extra.HANDOFF_CODE"

        /**
         * Proves the intent carrying that code came from this app's own
         * HandoffActivity. See handleHandoffReturn (WR-03).
         */
        const val EXTRA_HANDOFF_TOKEN = "com.rentular.app.extra.HANDOFF_TOKEN"

        private const val STATE_ORIGIN = "rentular_origin"
        // Check versions again when resuming after this long (1 hour).
        private const val GATE_RECHECK_MS = 60L * 60L * 1000L
        // Reload when resuming after this long in the background (2 hours).
        private const val STALE_AFTER_MS = 2L * 60L * 60L * 1000L
    }
}
