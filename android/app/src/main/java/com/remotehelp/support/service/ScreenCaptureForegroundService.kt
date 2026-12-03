package com.remotehelp.support.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.remotehelp.support.MainActivity
import com.remotehelp.support.signaling.SignalingClient
import com.remotehelp.support.webrtc.WebRtcClient

class ScreenCaptureForegroundService : Service() {

    companion object {
        const val ACTION_START = "com.remotehelp.support.ACTION_START_CAPTURE"
        const val ACTION_STOP = "com.remotehelp.support.ACTION_STOP_CAPTURE"
        const val ACTION_TOGGLE_MUTE = "com.remotehelp.support.ACTION_TOGGLE_MUTE"

        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_DATA = "projection_data"
        const val EXTRA_REQUEST_ID = "request_id"
        const val EXTRA_WS_URL = "ws_url"
        const val EXTRA_TOKEN = "firebase_token"
        const val EXTRA_MUTED = "muted"

        private const val CHANNEL_ID = "remote_help_screen_share"
        private const val NOTIFICATION_ID = 4102
    }

    private var signalingClient: SignalingClient? = null
    private var webRtcClient: WebRtcClient? = null
    private var activeRequestId: String = ""

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, -1)
                val data: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(EXTRA_DATA, Intent::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(EXTRA_DATA)
                }
                val requestId = intent.getStringExtra(EXTRA_REQUEST_ID) ?: ""
                val wsUrl = intent.getStringExtra(EXTRA_WS_URL) ?: ""
                val token = intent.getStringExtra(EXTRA_TOKEN) ?: ""

                if (data == null || requestId.isEmpty() || wsUrl.isEmpty()) {
                    stopSelf()
                    return START_NOT_STICKY
                }

                activeRequestId = requestId
                startVisibleForegroundNotification()
                startStreaming(requestId, wsUrl, token, data)
            }

            ACTION_TOGGLE_MUTE -> {
                val muted = intent.getBooleanExtra(EXTRA_MUTED, false)
                webRtcClient?.setAudioMuted(muted)
            }

            ACTION_STOP -> {
                stopAllCapture()
            }
        }
        return START_NOT_STICKY
    }

    private fun startVisibleForegroundNotification() {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Screen Sharing Active",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Persistent notification shown while sharing your screen with support."
        }
        manager.createNotificationChannel(channel)

        val openAppIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE
        )

        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, ScreenCaptureForegroundService::class.java).apply {
                action = ACTION_STOP
            },
            PendingIntent.FLAG_IMMUTABLE
        )

        val notification: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Remote Help Support")
            .setContentText("Screen sharing is active with your authorized admin")
            .setSmallIcon(android.R.drawable.presence_video_online)
            .setOngoing(true)
            .setContentIntent(openAppIntent)
            .addAction(android.R.drawable.ic_media_pause, "Stop Sharing", stopIntent)
            .build()

        val hasMicPermission = ContextCompat.checkSelfPermission(
            this,
            android.Manifest.permission.RECORD_AUDIO
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val fgsType = if (hasMicPermission) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            } else {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            }
            startForeground(NOTIFICATION_ID, notification, fgsType)
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun startStreaming(
        requestId: String,
        wsUrl: String,
        token: String,
        projectionData: Intent
    ) {
        val signaling = SignalingClient(wsUrl, token, requestId)
        signalingClient = signaling

        val rtc = WebRtcClient(this, signaling, requestId)
        webRtcClient = rtc

        signaling.setListener(object : SignalingClient.Listener {
            override fun onRoomJoined() {
                rtc.startScreenAndAudioCapture(projectionData)
            }

            override fun onPeerJoined() {
                rtc.createAndSendOffer()
            }

            override fun onRemoteAnswer(sdp: String) {
                rtc.setRemoteAnswer(sdp)
            }

            override fun onRemoteIce(candidate: String, sdpMid: String, sdpMLineIndex: Int) {
                rtc.addIceCandidate(candidate, sdpMid, sdpMLineIndex)
            }

            override fun onSessionEnded() {
                stopAllCapture()
            }
        })

        signaling.connect()
    }

    private fun stopAllCapture() {
        if (activeRequestId.isNotEmpty()) {
            signalingClient?.sendScreenStopped(activeRequestId)
        }
        webRtcClient?.dispose()
        webRtcClient = null
        signalingClient?.disconnect()
        signalingClient = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        webRtcClient?.dispose()
        signalingClient?.disconnect()
        super.onDestroy()
    }
}
