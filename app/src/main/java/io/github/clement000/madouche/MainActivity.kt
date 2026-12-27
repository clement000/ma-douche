package io.github.clement000.madouche

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.AtomicFile
import android.view.WindowInsets
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.nio.ByteBuffer

/** Affiche l'écran (assets/www) et lui prête le Bluetooth, le stockage et les fichiers. */
class MainActivity : Activity() {
    private companion object {
        const val ORIGIN = "appassets.androidplatform.net" // domaine réservé par Google à cet usage
        const val REQUEST_EXPORT = 3
        const val REQUEST_IMPORT = 4
        const val MAX_IMPORT = 20_000_000
        val TYPES = mapOf("html" to "text/html", "js" to "text/javascript", "css" to "text/css", "woff2" to "font/woff2")
    }

    private lateinit var web: WebView
    private lateinit var ble: Ble
    private val store by lazy { AtomicFile(File(filesDir, "state.json")) }
    private var fileRequest = 0
    private var exported = ""

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ble = Ble(this, ::reply)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        web = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.textZoom = 100
            isVerticalScrollBarEnabled = false
            webViewClient = Client()
            addJavascriptInterface(Bridge(), "Android")
        }
        val root = FrameLayout(this).apply { setBackgroundColor(Color.WHITE); addView(web) }
        setContentView(root)
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
            root.setOnApplyWindowInsetsListener { view, insets ->
                val i = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                view.setPadding(i.left, i.top, i.right, i.bottom)
                WindowInsets.CONSUMED
            }
        }
        web.loadUrl("https://$ORIGIN/index.html")
    }

    override fun onDestroy() {
        ble.close()
        web.destroy()
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        web.evaluateJavascript("window.onBack?.() ?? false") { if (it != "true") moveTaskToBack(true) }
    }

    override fun onRequestPermissionsResult(request: Int, permissions: Array<out String>, results: IntArray) {
        if (request == Ble.REQUEST_PERMISSION) ble.onPermission(results)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        val uri = data?.data?.takeIf { result == RESULT_OK }
        when (request) {
            Ble.REQUEST_ENABLE -> ble.onEnabled(result == RESULT_OK)
            REQUEST_EXPORT, REQUEST_IMPORT -> {
                if (uri == null) return reply(fileRequest, null, null)
                runCatching { if (request == REQUEST_EXPORT) writeTo(uri) else readFrom(uri) }
                    .onSuccess { reply(fileRequest, null, it) }
                    .onFailure { reply(fileRequest, "fichier inaccessible", null) }
            }
        }
    }

    private fun writeTo(uri: Uri): String {
        (contentResolver.openOutputStream(uri, "wt") ?: throw FileNotFoundException()).use { it.write(exported.toByteArray()) }
        return "ok"
    }

    private fun readFrom(uri: Uri): String =
        (contentResolver.openInputStream(uri) ?: throw FileNotFoundException()).use { input ->
            val bytes = ByteArray(MAX_IMPORT)
            var size = 0
            while (size < MAX_IMPORT) { val n = input.read(bytes, size, MAX_IMPORT - size); if (n < 0) break; size += n }
            // Excel enregistre souvent les CSV en Windows-1252 : des accents qui ne sont pas de l'UTF-8 valide.
            runCatching { Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes, 0, size)).toString() }
                .getOrElse { String(bytes, 0, size, charset("windows-1252")) }
        }

    private fun reply(id: Int, error: String?, value: String?) {
        fun js(s: String?) = s?.let(JSONObject::quote) ?: "null"
        web.evaluateJavascript("window.nativeReply($id, ${js(error)}, ${js(value)})", null)
    }

    /** Ne sert que les fichiers de l'app ; toute autre adresse est refusée. */
    private inner class Client : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
            val path = request.url.path.orEmpty().trimStart('/')
            val type = TYPES[path.substringAfterLast('.')]
            val stream = if (request.url.host == ORIGIN && type != null) runCatching { assets.open("www/$path") }.getOrNull() else null
            return stream?.let { WebResourceResponse(type, if (type == "font/woff2") null else "utf-8", it) }
                ?: WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), "".byteInputStream())
        }
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
    }

    /** Appelé par native.js, depuis un autre fil que l'interface. */
    @Suppress("unused")
    private inner class Bridge {
        @JavascriptInterface fun connect(id: Int) = runOnUiThread { ble.connect(id) }
        @JavascriptInterface fun read(id: Int, uuid: String) = runOnUiThread { ble.read(id, uuid) }
        @JavascriptInterface fun write(id: Int, uuid: String, hex: String) = runOnUiThread { ble.write(id, uuid, hex) }
        @JavascriptInterface fun disconnect(id: Int) = runOnUiThread { ble.disconnect(id) }

        @JavascriptInterface fun load(): String? = runCatching { store.readFully().decodeToString() }.getOrNull()
        @JavascriptInterface fun save(json: String) {
            val out = store.startWrite()
            try { out.write(json.toByteArray()); store.finishWrite(out) } catch (e: Exception) { store.failWrite(out); throw e }
        }
        @JavascriptInterface fun keepDamaged() {
            runCatching { store.baseFile.copyTo(File(filesDir, "state-illisible-${System.currentTimeMillis()}.json")) }
        }

        @JavascriptInterface fun exportFile(id: Int, name: String, text: String) = runOnUiThread {
            fileRequest = id
            exported = text
            pickFile(Intent(Intent.ACTION_CREATE_DOCUMENT).setType("text/csv").putExtra(Intent.EXTRA_TITLE, name), REQUEST_EXPORT)
        }
        @JavascriptInterface fun importFile(id: Int) = runOnUiThread {
            fileRequest = id
            // Selon l'app d'origine, un .csv peut être annoncé sous un autre type.
            pickFile(Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*"), REQUEST_IMPORT)
        }
        private fun pickFile(intent: Intent, request: Int) {
            runCatching { startActivityForResult(intent.addCategory(Intent.CATEGORY_OPENABLE), request) }
                .onFailure { reply(fileRequest, "aucune app de fichiers", null) }
        }

        @JavascriptInterface fun keepScreenOn(on: Boolean) = runOnUiThread {
            if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
        @JavascriptInterface fun version(): String = BuildConfig.VERSION_NAME
    }
}
