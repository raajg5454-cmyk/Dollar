export type SignalingEventHandler = (event: Record<string, unknown>) => void;

export type WsConnectionStatus = 'disconnected' | 'connecting' | 'authenticated' | 'error';

export class SignalingService {
  private ws: WebSocket | null = null;
  private status: WsConnectionStatus = 'disconnected';
  private listeners = new Set<SignalingEventHandler>();
  private statusListeners = new Set<(status: WsConnectionStatus) => void>();
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private currentToken: string | null = null;
  private currentRole: 'user' | 'admin' = 'user';
  private activeRoomId: string | null = null;
  private destroyed = false;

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

  connect(token: string, role: 'user' | 'admin') {
    this.destroyed = false;
    this.currentToken = token;
    this.currentRole = role;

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
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;

    const socket = new WebSocket(wsUrl);
    this.ws = socket;

    socket.onopen = () => {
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
        this.setStatus('error');
      }

      for (const cb of this.listeners) {
        cb(parsed);
      }
    };

    socket.onerror = () => {
      this.setStatus('error');
    };

    socket.onclose = () => {
      if (this.pingTimer) {
        window.clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      this.ws = null;
      if (!this.destroyed) {
        this.setStatus('disconnected');
        this.reconnectTimer = window.setTimeout(() => {
          this.openSocket();
        }, 2500);
      }
    };
  }

  joinRoom(requestId: string) {
    this.activeRoomId = requestId;
    if (this.status === 'authenticated') {
      this.send({ type: 'join_room', requestId });
    }
  }

  leaveRoom() {
    this.activeRoomId = null;
    this.send({ type: 'leave_room' });
  }

  send(payload: Record<string, unknown>) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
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
    this.setStatus('disconnected');
  }
}

export const signalingService = new SignalingService();
