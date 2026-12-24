package com.example.chat

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONException
import org.json.JSONObject

/**
 * The chat page of Popbell:
 *
 *     startActivity(ChatActivity.intent(this, title = "G2 drum roaster"))
 *
 * Turn on the chat page in the console first. Needs androidx.activity, androidx.core and androidx.webkit, the
 * INTERNET permission, and in the manifest: <activity android:name=".ChatActivity" android:exported="false" />
 */
class ChatActivity : ComponentActivity() {
    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val web = WebView(this)
        web.settings.javaScriptEnabled = true
        // Without it the conversation is gone when the page is opened again.
        web.settings.domStorageEnabled = true
        web.webViewClient = object : WebViewClient() {
            // Only very old WebViews get here. The others send a message instead of following a link.
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.url.host == Uri.parse(SERVER).host) return false
                openOutside(request.url)
                return true
            }
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(web, "PopbellHost", setOf(SERVER)) { _, message, _, isMainFrame, _ ->
                if (isMainFrame) message.data?.let(::receive)
            }
        }
        setContentView(web)
        // Android 15 draws apps behind the system bars and the camera, and the keyboard covers what is below.
        val covered = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or
            WindowInsetsCompat.Type.ime()
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(android.R.id.content)) { view, insets ->
            val space = insets.getInsets(covered)
            view.setPadding(space.left, space.top, space.right, space.bottom)
            // Zero instead of consumed: a newer WebView makes room by itself, and has to hear that it need not.
            WindowInsetsCompat.Builder(insets).setInsets(covered, Insets.NONE).build()
        }
        web.loadUrl(intent.getStringExtra(ADDRESS)!!)
    }

    private fun receive(text: String) {
        val data = try {
            JSONObject(text)
        } catch (_: JSONException) {
            return
        }
        if (data.optString("source") != "popbell") return
        when (data.optString("type")) {
            "close" -> finish()
            "open" -> openOutside(Uri.parse(data.optString("url")))
        }
    }

    private fun openOutside(url: Uri) {
        if (url.scheme != "https") return
        // There may be no browser on the device.
        runCatching { startActivity(Intent(Intent.ACTION_VIEW, url)) }
    }

    companion object {
        private const val SERVER = "https://popbell.example.com"
        private const val SITE = "site_xxx"
        private const val ADDRESS = "address"

        /**
         * [title] is what the visitor is looking at in the app, [identity] the signed token from your server when
         * they are signed in. It stands behind "#", so that it never appears in a server's log.
         */
        fun intent(context: Context, title: String = "", identity: String? = null): Intent {
            val address = Uri.parse(SERVER).buildUpon()
                .appendPath("chat").appendPath(SITE)
                .appendQueryParameter("title", title)
            if (identity != null) address.encodedFragment("identity=$identity")
            return Intent(context, ChatActivity::class.java).putExtra(ADDRESS, address.build().toString())
        }
    }
}
