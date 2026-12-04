import { getWsUrl } from '../utils/apiBase';

export type SignalingEventHandler = (event: Record<string, unknown>) => void;

export type WsConnectionStatus = 'disconnected' | 'connecting' | 'authenticated' | 'error';

export class SignalingService {
  private ws: WebSocket | null = null;
  private localChannel: BroadcastChannel | null = null;
  private status: WsConnectionStatus = 'disconnected';
  private listeners = new Set<SignalingEventHandler>();
  private statusListeners = new Set<(status: WsConnectionStatus) => void>();
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private currentToken: string | null = null;
  private currentRole: 'user' | 'admin' = 'user';
  private activeRoomId: string | null = null;
  private destroyed = false;
  private everConnectedWs = false;
  private failedWsAttempts = 0;

  getStatus(): WsConnectionStatus {
    return this.status;
  }

  onStatusChange(cb: (status: WsConnectionStatus) => void): () => void {
    this.statusListeners.add(cb);
    cb(this.status);
    return () => {
      this.statusListeners.delete(cb);
    };
  }

  onEvent(cb: SignalingEventHandler): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private setStatus(next: WsConnectionStatus) {
    this.status = next;
    for (const cb of this.statusListeners) {
      cb(next);
    }
  }

  private ensureLocalChannel() {
    if (this.localChannel || typeof BroadcastChannel === 'undefined') return;
    this.localChannel = new BroadcastChannel('rhs_signaling_v1');
    this.localChannel.onmessage = (evt) => {
      const data = evt.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object') return;
      for (const cb of this.listeners) {
        cb(data);
      }
    };
  }

  connect(token: string, role: 'user' | 'admin') {
    this.destroyed = false;
    this.currentToken = token;
    this.currentRole = role;
    this.ensureLocalChannel();

    // Pure localStorage token (no backend WebSocket server like Vercel static hosting)
    if (token.startsWith('local_')) {
      this.setStatus('authenticated');
      return;
    }

    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      if (this.ws.readyState === WebSocket.OPEN) {
        this.send({ type: 'auth', token, role });
      }
      return;
    }

    this.openSocket();
  }

  private openSocket() {
    if (this.destroyed || !this.currentToken) return;
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    this.setStatus('connecting');
    const wsUrl = getWsUrl();

    let socket: WebSocket;
    try {
      socket = new WebSocket(wsUrl);
    } catch {
      this.setStatus('authenticated');
      return;
    }
    this.ws = socket;

    socket.onopen = () => {
      this.everConnectedWs = true;
      this.failedWsAttempts = 0;
      if (this.currentToken) {
        this.send({
          type: 'auth',
          token: this.currentToken,
          role: this.currentRole,
        });
      }
      if (this.pingTimer) window.clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => {
        this.send({ type: 'ping' });
      }, 25000);
    };

    socket.onmessage = (event) => {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }

      if (parsed.type === 'auth:ok') {
        this.setStatus('authenticated');
        if (this.activeRoomId) {
          this.send({ type: 'join_room', requestId: this.activeRoomId });
        }
      } else if (parsed.type === 'auth:error') {
        this.setStatus('authenticated');
      }

      for (const cb of this.listeners) {
        cb(parsed);
      }
    };

    socket.onerror = () => {
      // Handled smoothly in onclose fallback
    };

    socket.onclose = () => {
      if (this.pingTimer) {
        window.clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      this.ws = null;
      if (this.destroyed) return;

      this.failedWsAttempts += 1;
      // On static hosts like Vercel where no /ws server exists, fall back cleanly to local BroadcastChannel
      if (!this.everConnectedWs && this.failedWsAttempts >= 2) {
        this.setStatus('authenticated');
        return;
      }

      this.setStatus('disconnected');
      this.reconnectTimer = window.setTimeout(() => {
        this.openSocket();
      }, 3000);
    };
  }

  joinRoom(requestId: string) {
    this.activeRoomId = requestId;
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.status === 'authenticated') {
      this.send({ type: 'join_room', requestId });
    } else if (this.localChannel) {
      this.localChannel.postMessage({
        type: 'peer:joined',
        requestId,
        role: this.currentRole,
      });
    }
  }

  leaveRoom() {
    this.activeRoomId = null;
    this.send({ type: 'leave_room' });
  }

  send(payload: Record<string, unknown>) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
      return;
    }
    if (this.localChannel) {
      try {
        this.localChannel.postMessage({
          ...payload,
          fromRole: this.currentRole,
          relayedAt: Date.now(),
        });
      } catch {
        // ignore
      }
    }
  }

  disconnect() {
    this.destroyed = true;
    this.activeRoomId = null;
    this.currentToken = null;
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    if (this.localChannel) {
      this.localChannel.close();
      this.localChannel = null;
    }
    this.setStatus('disconnected');
  }
}

export const signalingService = new SignalingService();
