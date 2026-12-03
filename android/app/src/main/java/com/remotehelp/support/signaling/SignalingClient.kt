package com.remotehelp.support.signaling

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject

class SignalingClient(
    private val wsUrl: String,
    private val firebaseIdToken: String,
    private val requestId: String
) {
    interface Listener {
        fun onRoomJoined()
        fun onPeerJoined()
        fun onRemoteAnswer(sdp: String)
        fun onRemoteIce(candidate: String, sdpMid: String, sdpMLineIndex: Int)
        fun onSessionEnded()
    }

    private val client = OkHttpClient()
    private var webSocket: WebSocket? = null
    private var listener: Listener? = null

    fun setListener(listener: Listener) {
        this.listener = listener
    }

    fun connect() {
        val req = Request.Builder().url(wsUrl).build()
        webSocket = client.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                val authPayload = JSONObject().apply {
                    put("type", "auth")
                    put("token", firebaseIdToken)
                    put("role", "user")
                }
                webSocket.send(authPayload.toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val json = JSONObject(text)
                when (json.optString("type")) {
                    "auth:ok" -> {
                        val joinPayload = JSONObject().apply {
                            put("type", "join_room")
                            put("requestId", requestId)
                        }
                        webSocket.send(joinPayload.toString())
                    }
                    "room:joined" -> listener?.onRoomJoined()
                    "peer:joined" -> listener?.onPeerJoined()
                    "webrtc:answer" -> {
                        val sdpObj = json.optJSONObject("sdp")
                        val sdp = sdpObj?.optString("sdp") ?: ""
                        if (sdp.isNotEmpty()) listener?.onRemoteAnswer(sdp)
                    }
                    "webrtc:ice" -> {
                        val cand = json.optJSONObject("candidate") ?: return
                        listener?.onRemoteIce(
                            cand.optString("candidate"),
                            cand.optString("sdpMid"),
                            cand.optInt("sdpMLineIndex")
                        )
                    }
                    "session:ended" -> listener?.onSessionEnded()
                }
            }
        })
    }

    fun sendOffer(requestId: String, sdp: String) {
        val payload = JSONObject().apply {
            put("type", "webrtc:offer")
            put("requestId", requestId)
            put("sdp", JSONObject().apply {
                put("type", "offer")
                put("sdp", sdp)
            })
        }
        webSocket?.send(payload.toString())
    }

    fun sendIceCandidate(requestId: String, candidate: String, sdpMid: String, sdpMLineIndex: Int) {
        val payload = JSONObject().apply {
            put("type", "webrtc:ice")
            put("requestId", requestId)
            put("candidate", JSONObject().apply {
                put("candidate", candidate)
                put("sdpMid", sdpMid)
                put("sdpMLineIndex", sdpMLineIndex)
            })
        }
        webSocket?.send(payload.toString())
    }

    fun sendScreenStopped(requestId: String) {
        val payload = JSONObject().apply {
            put("type", "session:screen_stopped")
            put("requestId", requestId)
        }
        webSocket?.send(payload.toString())
    }

    fun disconnect() {
        webSocket?.close(1000, "Client stopped sharing")
        webSocket = null
    }
}
