import { apiUrl, getWsUrl } from '../utils/apiBase';
import { getActiveAuthToken } from './dataService';
import { signalingService } from './signalingService';

export interface StreamStats {
  iceState: string;
  resolution: string;
  fps: number;
  bitrateKbps: number;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export async function fetchIceServers(): Promise<RTCIceServer[]> {
  try {
    const token = await getActiveAuthToken();
    if (!token || token.startsWith('local_')) return DEFAULT_ICE_SERVERS;
    const res = await fetch(apiUrl('/api/ice-config'), {
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'include',
    });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) return DEFAULT_ICE_SERVERS;
    const data = (await res.json()) as { iceServers?: RTCIceServer[] };
    return Array.isArray(data.iceServers) && data.iceServers.length > 0
      ? data.iceServers
      : DEFAULT_ICE_SERVERS;
  } catch {
    return DEFAULT_ICE_SERVERS;
  }
}

export function isDisplayMediaSupported(): boolean {
  if (typeof window !== 'undefined' && window.AndroidScreenShare) {
    return true;
  }
  return Boolean(
    typeof navigator !== 'undefined' &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getDisplayMedia === 'function'
  );
}

export class WebRtcSessionManager {
  private pc: RTCPeerConnection | null = null;
  private screenStream: MediaStream | null = null;
  private audioStream: MediaStream | null = null;
  private remoteStream: MediaStream | null = null;
  private requestId: string | null = null;
  private role: 'user' | 'admin' = 'user';
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private unsubscribeSignaling: (() => void) | null = null;
  private statsTimer: number | null = null;
  private lastBytesReceived = 0;
  private lastStatsTime = 0;

  private onRemoteStreamCb: ((stream: MediaStream | null) => void) | null = null;
  private onIceStateCb: ((state: string) => void) | null = null;
  private onStatsCb: ((stats: StreamStats) => void) | null = null;
  private onLocalScreenEndedCb: (() => void) | null = null;

  setCallbacks(callbacks: {
    onRemoteStream?: (stream: MediaStream | null) => void;
    onIceStateChange?: (state: string) => void;
    onStats?: (stats: StreamStats) => void;
    onLocalScreenEnded?: () => void;
  }) {
    this.onRemoteStreamCb = callbacks.onRemoteStream ?? null;
    this.onIceStateCb = callbacks.onIceStateChange ?? null;
    this.onStatsCb = callbacks.onStats ?? null;
    this.onLocalScreenEndedCb = callbacks.onLocalScreenEnded ?? null;
  }

  async initPeerConnection(requestId: string, role: 'user' | 'admin'): Promise<RTCPeerConnection> {
    if (this.pc && this.requestId === requestId && this.role === role) {
      return this.pc;
    }
    this.closePeerOnly();

    this.requestId = requestId;
    this.role = role;
    const iceServers = await fetchIceServers();
    const pc = new RTCPeerConnection({ iceServers });
    this.pc = pc;
    this.remoteStream = new MediaStream();

    pc.onicecandidate = (event) => {
      if (event.candidate && this.requestId) {
        signalingService.send({
          type: 'webrtc:ice',
          requestId: this.requestId,
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      this.onIceStateCb?.(pc.iceConnectionState);
    };

    pc.ontrack = (event) => {
      if (!this.remoteStream) {
        this.remoteStream = new MediaStream();
      }
      if (event.streams && event.streams[0]) {
        event.streams[0].getTracks().forEach((track) => {
          if (!this.remoteStream!.getTracks().some((t) => t.id === track.id)) {
            this.remoteStream!.addTrack(track);
          }
        });
      } else {
        this.remoteStream.addTrack(event.track);
      }
      this.onRemoteStreamCb?.(this.remoteStream);
    };

    this.unsubscribeSignaling?.();
    this.unsubscribeSignaling = signalingService.onEvent((msg) => {
      void this.handleSignalingMessage(msg);
    });

    if (role === 'admin') {
      this.startStatsPolling();
    }

    return pc;
  }

  private async handleSignalingMessage(msg: Record<string, unknown>) {
    if (!this.pc || !this.requestId) return;
    if (msg.requestId !== this.requestId) return;

    const type = typeof msg.type === 'string' ? msg.type : '';
    try {
      if (type === 'webrtc:offer' && msg.sdp) {
        const offerDesc = msg.sdp as RTCSessionDescriptionInit;
        await this.pc.setRemoteDescription(new RTCSessionDescription(offerDesc));
        await this.flushPendingCandidates();
        const answer = await this.pc.createAnswer();
        await this.pc.setLocalDescription(answer);
        signalingService.send({
          type: 'webrtc:answer',
          requestId: this.requestId,
          sdp: answer,
        });
      } else if (type === 'webrtc:answer' && msg.sdp) {
        const answerDesc = msg.sdp as RTCSessionDescriptionInit;
        await this.pc.setRemoteDescription(new RTCSessionDescription(answerDesc));
        await this.flushPendingCandidates();
      } else if (type === 'webrtc:ice' && msg.candidate) {
        const cand = msg.candidate as RTCIceCandidateInit;
        if (this.pc.remoteDescription) {
          await this.pc.addIceCandidate(new RTCIceCandidate(cand));
        } else {
          this.pendingCandidates.push(cand);
        }
      } else if (type === 'peer:joined' && this.role === 'user' && this.screenStream) {
        // Re-offer when admin joins the room after user started capture
        await this.createAndSendOffer();
      } else if (type === 'session:screen_stopped' && this.role === 'admin') {
        this.remoteStream = new MediaStream();
        this.onRemoteStreamCb?.(null);
      }
    } catch (err) {
      console.error('WebRTC signaling error:', err);
    }
  }

  private async flushPendingCandidates() {
    if (!this.pc) return;
    while (this.pendingCandidates.length > 0) {
      const cand = this.pendingCandidates.shift();
      if (cand) {
        await this.pc.addIceCandidate(new RTCIceCandidate(cand));
      }
    }
  }

  async createAndSendOffer() {
    if (!this.pc || !this.requestId) return;
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    signalingService.send({
      type: 'webrtc:offer',
      requestId: this.requestId,
      sdp: offer,
    });
  }

  async startUserScreenShare(requestId: string): Promise<{ mode: 'android_apk' | 'browser'; stream: MediaStream | null }> {
    // 1. Check Native Android Kotlin Bridge (MediaProjection + Foreground Service)
    if (typeof window !== 'undefined' && window.AndroidScreenShare) {
      const token = (await getActiveAuthToken()) || '';
      const wsUrl = getWsUrl();

      return new Promise((resolve, reject) => {
        window.onAndroidScreenShareResult = (result) => {
          if (result.requestId === requestId && result.granted) {
            resolve({ mode: 'android_apk', stream: null });
          } else {
            reject(new Error(result.error || 'Android MediaProjection permission was denied by user.'));
          }
        };
        window.AndroidScreenShare!.requestScreenCapture(requestId, wsUrl, token);
      });
    }

    // 2. Real Browser Screen Capture API (triggers native OS/browser permission prompt)
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
      throw new Error(
        'This mobile browser does not expose getDisplayMedia(). Please install the Remote Help Support Android APK for official MediaProjection screen capture.'
      );
    }

    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: { ideal: 24, max: 30 },
      },
      audio: false,
    });

    this.screenStream = stream;
    const pc = await this.initPeerConnection(requestId, 'user');

    stream.getTracks().forEach((track) => {
      pc.addTrack(track, stream);
      track.onended = () => {
        this.stopScreenShareOnly();
        this.onLocalScreenEndedCb?.();
      };
    });

    await this.createAndSendOffer();
    return { mode: 'browser', stream };
  }

  async enableVoiceAudio(requestId: string, role: 'user' | 'admin'): Promise<boolean> {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      throw new Error('Microphone audio is not supported in this browser.');
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    this.audioStream = stream;
    const pc = await this.initPeerConnection(requestId, role);

    stream.getAudioTracks().forEach((track) => {
      pc.addTrack(track, stream);
    });

    if (role === 'user') {
      await this.createAndSendOffer();
    } else {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      signalingService.send({
        type: 'webrtc:offer',
        requestId,
        sdp: offer,
      });
    }
    return true;
  }

  setVoiceMuted(muted: boolean) {
    if (window.AndroidScreenShare?.setVoiceMuted) {
      window.AndroidScreenShare.setVoiceMuted(muted);
    }
    if (this.audioStream) {
      this.audioStream.getAudioTracks().forEach((t) => {
        t.enabled = !muted;
      });
    }
  }

  stopScreenShareOnly() {
    if (this.requestId && window.AndroidScreenShare) {
      window.AndroidScreenShare.stopScreenCapture(this.requestId);
    }
    if (this.screenStream) {
      this.screenStream.getTracks().forEach((t) => t.stop());
      this.screenStream = null;
    }
    if (this.pc) {
      this.pc.getSenders().forEach((sender) => {
        if (sender.track && sender.track.kind === 'video') {
          try {
            this.pc?.removeTrack(sender);
          } catch {
            // ignore
          }
        }
      });
    }
    if (this.requestId) {
      signalingService.send({
        type: 'session:screen_stopped',
        requestId: this.requestId,
      });
    }
  }

  private startStatsPolling() {
    if (this.statsTimer) window.clearInterval(this.statsTimer);
    this.statsTimer = window.setInterval(async () => {
      if (!this.pc) return;
      try {
        const report = await this.pc.getStats();
        let resolution = 'Waiting for stream';
        let fps = 0;
        let bitrateKbps = 0;

        report.forEach((stat) => {
          if (stat.type === 'inbound-rtp' && stat.kind === 'video') {
            const s = stat as unknown as {
              frameWidth?: number;
              frameHeight?: number;
              framesPerSecond?: number;
              bytesReceived?: number;
            };
            if (s.frameWidth && s.frameHeight) {
              resolution = `${s.frameWidth}x${s.frameHeight}`;
            }
            if (typeof s.framesPerSecond === 'number') {
              fps = Math.round(s.framesPerSecond);
            }
            if (typeof s.bytesReceived === 'number') {
              const now = Date.now();
              if (this.lastStatsTime > 0 && now > this.lastStatsTime) {
                const deltaBytes = s.bytesReceived - this.lastBytesReceived;
                const deltaSec = (now - this.lastStatsTime) / 1000;
                bitrateKbps = Math.max(0, Math.round((deltaBytes * 8) / deltaSec / 1000));
              }
              this.lastBytesReceived = s.bytesReceived;
              this.lastStatsTime = now;
            }
          }
        });

        this.onStatsCb?.({
          iceState: this.pc.iceConnectionState,
          resolution,
          fps,
          bitrateKbps,
        });
      } catch {
        // ignore stats read errors during teardown
      }
    }, 2000);
  }

  private closePeerOnly() {
    if (this.statsTimer) {
      window.clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    this.unsubscribeSignaling?.();
    this.unsubscribeSignaling = null;
    if (this.pc) {
      this.pc.close();
      this.pc = null;
    }
    this.pendingCandidates = [];
    this.remoteStream = null;
    this.lastBytesReceived = 0;
    this.lastStatsTime = 0;
  }

  destroyAll() {
    if (this.requestId && window.AndroidScreenShare) {
      window.AndroidScreenShare.stopScreenCapture(this.requestId);
    }
    if (this.screenStream) {
      this.screenStream.getTracks().forEach((t) => t.stop());
      this.screenStream = null;
    }
    if (this.audioStream) {
      this.audioStream.getTracks().forEach((t) => t.stop());
      this.audioStream = null;
    }
    this.closePeerOnly();
    this.onRemoteStreamCb?.(null);
    this.requestId = null;
  }
}

export const webrtcManager = new WebRtcSessionManager();
