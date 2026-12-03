import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import express, { Request, Response, NextFunction } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import {
  initializeApp as initializeAdminApp,
  getApps as getAdminApps,
  getApp as getAdminApp,
} from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { buildZipBuffer, collectDirectoryEntries, ZipSourceEntry } from './serverZip';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface FirebaseConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
}

function loadFirebaseConfig(): FirebaseConfig {
  const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) {
    return {};
  }
  try {
    return JSON.parse(fs.readFileSync(configPath, 'utf8')) as FirebaseConfig;
  } catch {
    return {};
  }
}

const firebaseConfig = loadFirebaseConfig();
const isValidProject =
  Boolean(firebaseConfig.projectId) &&
  firebaseConfig.projectId !== 'remixed-project-id';

if (isValidProject) {
  if (!getAdminApps().length) {
    initializeAdminApp({ projectId: firebaseConfig.projectId });
  } else {
    getAdminApp();
  }
}

const BOOTSTRAPPED_ADMIN_EMAIL = 'raajg5454@gmail.com';
const promotedAdminUids = new Set<string>();

interface AuthenticatedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
  isAdmin: boolean;
}

interface AuthedRequest extends Request {
  user?: AuthenticatedUser;
}

async function verifyFirebaseBearerToken(token: string): Promise<AuthenticatedUser | null> {
  if (!isValidProject || !token) return null;
  try {
    const decoded = await getAdminAuth().verifyIdToken(token);
    const email = typeof decoded.email === 'string' ? decoded.email : '';
    const emailVerified = decoded.email_verified === true;
    const isAdmin =
      (email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL && emailVerified) ||
      promotedAdminUids.has(decoded.uid);
    return {
      uid: decoded.uid,
      email,
      emailVerified,
      name: typeof decoded.name === 'string' && decoded.name ? decoded.name : email || 'User',
      isAdmin,
    };
  } catch {
    return null;
  }
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing Authorization Bearer token' });
    return;
  }
  const token = authHeader.slice(7).trim();
  const user = await verifyFirebaseBearerToken(token);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired authentication token' });
    return;
  }
  req.user = user;
  next();
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.user?.isAdmin) {
    res.status(403).json({ error: 'Administrator privileges required' });
    return;
  }
  next();
}

// --- WebSocket Signaling State ---
interface SignalingClient {
  id: string;
  ws: WebSocket;
  user: AuthenticatedUser | null;
  role: 'user' | 'admin';
  roomId: string | null;
  connectedAt: number;
}

interface SupportRoom {
  requestId: string;
  ownerUid: string | null;
  adminUid: string | null;
  clients: Set<SignalingClient>;
}

const clients = new Set<SignalingClient>();
const rooms = new Map<string, SupportRoom>();

function getOrCreateRoom(requestId: string): SupportRoom {
  let room = rooms.get(requestId);
  if (!room) {
    room = {
      requestId,
      ownerUid: null,
      adminUid: null,
      clients: new Set(),
    };
    rooms.set(requestId, room);
  }
  return room;
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastPresenceToAdmins() {
  const onlineUserUids = new Set<string>();
  const onlineAdminUids = new Set<string>();
  for (const c of clients) {
    if (c.user) {
      if (c.role === 'admin' && c.user.isAdmin) {
        onlineAdminUids.add(c.user.uid);
      } else {
        onlineUserUids.add(c.user.uid);
      }
    }
  }
  const message = {
    type: 'presence:update',
    onlineUserUids: Array.from(onlineUserUids),
    onlineAdminUids: Array.from(onlineAdminUids),
    activeRoomCount: rooms.size,
  };
  for (const c of clients) {
    if (c.user?.isAdmin && c.role === 'admin') {
      sendJson(c.ws, message);
    }
  }
}

function removeClientFromRoom(client: SignalingClient) {
  if (!client.roomId) return;
  const room = rooms.get(client.roomId);
  if (!room) {
    client.roomId = null;
    return;
  }
  room.clients.delete(client);
  for (const peer of room.clients) {
    sendJson(peer.ws, {
      type: 'peer:left',
      requestId: room.requestId,
      uid: client.user?.uid ?? null,
      role: client.role,
    });
  }
  if (room.clients.size === 0) {
    rooms.delete(room.requestId);
  }
  client.roomId = null;
}

async function startServer() {
  const app = express();
  const server = http.createServer(app);
  app.use(express.json({ limit: '64kb' }));

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'Remote Help Support Signaling & API',
      wsConnections: clients.size,
      activeRooms: rooms.size,
    });
  });

  // Protected WebRTC ICE Server configuration endpoint
  app.get('/api/ice-config', requireAuth, (_req, res) => {
    const iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }> = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ];
    if (process.env.TURN_URL && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
      iceServers.push({
        urls: process.env.TURN_URL,
        username: process.env.TURN_USERNAME,
        credential: process.env.TURN_CREDENTIAL,
      });
    }
    res.json({ iceServers });
  });

  // Protected Admin Live Presence endpoint
  app.get('/api/admin/live-presence', requireAuth, requireAdmin, (_req, res) => {
    const onlineUsers: Array<{ uid: string; name: string; connectedAt: number; roomId: string | null }> = [];
    for (const c of clients) {
      if (c.user && c.role === 'user') {
        onlineUsers.push({
          uid: c.user.uid,
          name: c.user.name,
          connectedAt: c.connectedAt,
          roomId: c.roomId,
        });
      }
    }
    res.json({
      onlineUsers,
      activeRooms: Array.from(rooms.values()).map((r) => ({
        requestId: r.requestId,
        ownerUid: r.ownerUid,
        adminUid: r.adminUid,
        peerCount: r.clients.size,
      })),
    });
  });

  // Sync promoted admin UIDs for WebSocket signaling access
  app.post('/api/admin/sync-admin', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const uid = typeof req.body?.uid === 'string' ? req.body.uid.trim() : '';
    const grant = req.body?.grant !== false;
    if (!uid || !/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
      res.status(400).json({ error: 'Invalid uid' });
      return;
    }
    if (grant) {
      promotedAdminUids.add(uid);
    } else {
      promotedAdminUids.delete(uid);
    }
    res.json({ ok: true, uid, grant });
  });

  // Download native Android Kotlin project ZIP (for Android Studio APK build)
  app.get('/api/download/android-project.zip', (_req, res) => {
    try {
      const entries: ZipSourceEntry[] = [];
      collectDirectoryEntries(
        path.resolve(__dirname, 'android'),
        'remote-help-support-android/android',
        entries
      );
      const docPath = path.resolve(__dirname, 'ARCHITECTURE_AND_DEPLOYMENT.md');
      if (fs.existsSync(docPath)) {
        entries.push({
          archivePath: 'remote-help-support-android/ARCHITECTURE_AND_DEPLOYMENT.md',
          absolutePath: docPath,
        });
      }
      const zipBuf = buildZipBuffer(entries);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="remote-help-support-android.zip"'
      );
      res.setHeader('Content-Length', String(zipBuf.length));
      res.send(zipBuf);
    } catch (err) {
      console.error('Android ZIP generation error:', err);
      res.status(500).json({ error: 'Unable to generate Android project ZIP' });
    }
  });

  // Download full source code project ZIP (excludes node_modules, dist, .env secrets)
  app.get('/api/download/full-project.zip', (_req, res) => {
    try {
      const entries = collectDirectoryEntries(__dirname, 'remote-help-support');
      const zipBuf = buildZipBuffer(entries);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="remote-help-support-project.zip"'
      );
      res.setHeader('Content-Length', String(zipBuf.length));
      res.send(zipBuf);
    } catch (err) {
      console.error('Project ZIP generation error:', err);
      res.status(500).json({ error: 'Unable to generate project ZIP' });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server },
      },
      legacy: {
        skipWebSocketTokenCheck: true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (request, socket, head) => {
    const pathname = (request.url || '').split('?')[0];
    if (pathname === '/ws') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });

  wss.on('connection', (ws: WebSocket) => {
    const client: SignalingClient = {
      id: `ws_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      ws,
      user: null,
      role: 'user',
      roomId: null,
      connectedAt: Date.now(),
    };
    clients.add(client);

    sendJson(ws, { type: 'ws:connected', clientId: client.id });

    ws.on('message', async (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        sendJson(ws, { type: 'ws:error', message: 'Invalid JSON payload' });
        return;
      }

      const type = typeof msg.type === 'string' ? msg.type : '';

      if (type === 'ping') {
        sendJson(ws, { type: 'pong', ts: Date.now() });
        return;
      }

      if (type === 'auth') {
        const token = typeof msg.token === 'string' ? msg.token : '';
        const requestedRole = msg.role === 'admin' ? 'admin' : 'user';
        const verifiedUser = await verifyFirebaseBearerToken(token);
        if (!verifiedUser) {
          sendJson(ws, { type: 'auth:error', message: 'Authentication verification failed' });
          return;
        }
        if (requestedRole === 'admin' && !verifiedUser.isAdmin) {
          sendJson(ws, { type: 'auth:error', message: 'Not authorized as support admin' });
          return;
        }
        client.user = verifiedUser;
        client.role = requestedRole;
        sendJson(ws, {
          type: 'auth:ok',
          uid: verifiedUser.uid,
          role: client.role,
          isAdmin: verifiedUser.isAdmin,
        });
        broadcastPresenceToAdmins();
        return;
      }

      // All subsequent signaling messages require verified authentication
      if (!client.user) {
        sendJson(ws, { type: 'ws:error', message: 'Authenticate before sending signaling events' });
        return;
      }

      if (type === 'join_room') {
        const requestId = typeof msg.requestId === 'string' ? msg.requestId.trim() : '';
        if (!requestId || !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId)) {
          sendJson(ws, { type: 'ws:error', message: 'Invalid requestId' });
          return;
        }
        removeClientFromRoom(client);
        const room = getOrCreateRoom(requestId);
        if (client.role === 'admin') {
          if (!client.user.isAdmin) {
            sendJson(ws, { type: 'ws:error', message: 'Admin privileges required' });
            return;
          }
          room.adminUid = client.user.uid;
        } else {
          if (room.ownerUid && room.ownerUid !== client.user.uid) {
            sendJson(ws, { type: 'ws:error', message: 'Room belongs to another user' });
            return;
          }
          room.ownerUid = client.user.uid;
        }
        room.clients.add(client);
        client.roomId = requestId;

        const peers = Array.from(room.clients)
          .filter((c) => c !== client && c.user)
          .map((c) => ({
            uid: c.user!.uid,
            name: c.user!.name,
            role: c.role,
          }));

        sendJson(ws, {
          type: 'room:joined',
          requestId,
          peers,
        });

        for (const peer of room.clients) {
          if (peer !== client) {
            sendJson(peer.ws, {
              type: 'peer:joined',
              requestId,
              uid: client.user.uid,
              name: client.user.name,
              role: client.role,
            });
          }
        }
        broadcastPresenceToAdmins();
        return;
      }

      if (type === 'leave_room') {
        removeClientFromRoom(client);
        broadcastPresenceToAdmins();
        return;
      }

      // Room-scoped WebRTC & session signaling relay
      const allowedRelayTypes = new Set([
        'webrtc:offer',
        'webrtc:answer',
        'webrtc:ice',
        'session:accepted',
        'session:rejected',
        'session:consent_granted',
        'session:screen_started',
        'session:screen_stopped',
        'session:voice_toggle',
        'session:ended',
        'chat:message',
      ]);

      if (allowedRelayTypes.has(type)) {
        const targetRequestId =
          typeof msg.requestId === 'string' ? msg.requestId : client.roomId;
        if (!targetRequestId) {
          sendJson(ws, { type: 'ws:error', message: 'Not joined to a session room' });
          return;
        }
        const room = rooms.get(targetRequestId);
        if (!room || !room.clients.has(client)) {
          sendJson(ws, { type: 'ws:error', message: 'Not a member of this session room' });
          return;
        }

        // Only admins can emit session:accepted or session:rejected
        if ((type === 'session:accepted' || type === 'session:rejected') && !client.user.isAdmin) {
          sendJson(ws, { type: 'ws:error', message: 'Only authorized admins can accept or reject sessions' });
          return;
        }

        for (const peer of room.clients) {
          if (peer !== client) {
            sendJson(peer.ws, {
              ...msg,
              fromUid: client.user.uid,
              fromRole: client.role,
              relayedAt: Date.now(),
            });
          }
        }
        return;
      }
    });

    ws.on('close', () => {
      removeClientFromRoom(client);
      clients.delete(client);
      broadcastPresenceToAdmins();
    });

    ws.on('error', () => {
      removeClientFromRoom(client);
      clients.delete(client);
    });
  });

  const PORT = Number(process.env.PORT || 3000);
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Remote Help Support server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
