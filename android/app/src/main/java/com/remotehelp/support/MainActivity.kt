package com.remotehelp.support

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.remotehelp.support.service.ScreenCaptureForegroundService
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var pendingRequestId: String = ""
    private var pendingWsUrl: String = ""
    private var pendingToken: String = ""

    private val screenCaptureLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val data = result.data
        if (result.resultCode == Activity.RESULT_OK && data != null) {
            val serviceIntent = Intent(this, ScreenCaptureForegroundService::class.java).apply {
                action = ScreenCaptureForegroundService.ACTION_START
                putExtra(ScreenCaptureForegroundService.EXTRA_RESULT_CODE, result.resultCode)
                putExtra(ScreenCaptureForegroundService.EXTRA_DATA, data)
                putExtra(ScreenCaptureForegroundService.EXTRA_REQUEST_ID, pendingRequestId)
                putExtra(ScreenCaptureForegroundService.EXTRA_WS_URL, pendingWsUrl)
                putExtra(ScreenCaptureForegroundService.EXTRA_TOKEN, pendingToken)
            }
            ContextCompat.startForegroundService(this, serviceIntent)
            notifyWebBridge(pendingRequestId, granted = true, error = null)
        } else {
            notifyWebBridge(
                pendingRequestId,
                granted = false,
                error = "User declined Android screen-capture permission."
            )
        }
    }

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) {
        launchMediaProjectionDialog()
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            webViewClient = WebViewClient()
            webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest) {
                    request.grant(request.resources)
                }
            }
            addJavascriptInterface(AndroidScreenShareBridge(), "AndroidScreenShare")
            loadUrl(BuildConfig.APP_BASE_URL)
        }

        setContentView(webView)
    }

    private fun ensurePermissionsAndCapture() {
        val needed = mutableListOf<String>()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
            != PackageManager.PERMISSION_GRANTED
        ) {
            needed.add(Manifest.permission.RECORD_AUDIO)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED
        ) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS)
        }

        if (needed.isNotEmpty()) {
            permissionLauncher.launch(needed.toTypedArray())
        } else {
            launchMediaProjectionDialog()
        }
    }

    private fun launchMediaProjectionDialog() {
        val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        screenCaptureLauncher.launch(mgr.createScreenCaptureIntent())
    }

    private fun notifyWebBridge(requestId: String, granted: Boolean, error: String?) {
        val json = JSONObject().apply {
            put("requestId", requestId)
            put("granted", granted)
            if (error != null) put("error", error)
        }
        val script = "window.onAndroidScreenShareResult && window.onAndroidScreenShareResult($json);"
        runOnUiThread {
            webView.evaluateJavascript(script, null)
        }
    }

    inner class AndroidScreenShareBridge {
        @JavascriptInterface
        fun isNativeAndroidApp(): Boolean = true

        @JavascriptInterface
        fun requestScreenCapture(requestId: String, wsUrl: String, firebaseIdToken: String) {
            pendingRequestId = requestId
            pendingWsUrl = wsUrl
            pendingToken = firebaseIdToken
            runOnUiThread {
                ensurePermissionsAndCapture()
            }
        }

        @JavascriptInterface
        fun stopScreenCapture(requestId: String) {
            val stopIntent = Intent(this@MainActivity, ScreenCaptureForegroundService::class.java).apply {
                action = ScreenCaptureForegroundService.ACTION_STOP
            }
            startService(stopIntent)
        }

        @JavascriptInterface
        fun setVoiceMuted(muted: Boolean) {
            val muteIntent = Intent(this@MainActivity, ScreenCaptureForegroundService::class.java).apply {
                action = ScreenCaptureForegroundService.ACTION_TOGGLE_MUTE
                putExtra(ScreenCaptureForegroundService.EXTRA_MUTED, muted)
            }
            startService(muteIntent)
        }
    }
}
