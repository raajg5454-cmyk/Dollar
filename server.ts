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
import {
  bootstrapEnvAdminIfConfigured,
  clampStr,
  findUserByPhone,
  hashPassword,
  loadStore,
  maskPhone,
  normalizePhone,
  safeId,
  sanitizePlatform,
  saveStore,
  signSessionToken,
  StoredSupportMessage,
  StoredSupportRequest,
  StoredUser,
  toPrivateInfo,
  toPublicProfile,
  toSessionUser,
  verifyPassword,
  verifySessionToken,
} from './serverStore';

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
const SESSION_COOKIE_NAME = 'rhs_session';
const store = loadStore();

// Backwards-compatible migration for promoted admins already in store
const promotedAdminUids = new Set<string>(Object.keys(store.admins));

interface AuthenticatedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
  phoneNumber: string;
  authProvider: 'mobile' | 'google';
  isAdmin: boolean;
}

interface AuthedRequest extends Request {
  user?: AuthenticatedUser;
  issuedToken?: string;
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

function isHttpsRequest(req: Request): boolean {
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return req.secure || proto.includes('https');
}

function setSessionCookie(req: Request, res: Response, token: string) {
  const secure = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'Path=/',
    'Max-Age=604800',
    secure ? 'SameSite=None; Secure' : 'SameSite=Lax',
  ];
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response) {
  const secure = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'Path=/',
    'Max-Age=0',
    secure ? 'SameSite=None; Secure' : 'SameSite=Lax',
  ];
  res.setHeader('Set-Cookie', parts.join('; '));
}

function isUserAdminInStore(uid: string, email: string, emailVerified: boolean): boolean {
  if (email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL && emailVerified) {
    return true;
  }
  return Boolean(store.admins[uid]) || promotedAdminUids.has(uid);
}

function ensureGoogleUserInStore(decoded: {
  uid: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  phone_number?: string;
}, devicePlatformRaw?: unknown): { user: StoredUser; isAdmin: boolean } {
  const now = Date.now();
  const email = typeof decoded.email === 'string' ? decoded.email : '';
  const emailVerified = decoded.email_verified === true;
  const existing = store.users[decoded.uid];
  const platform = sanitizePlatform(devicePlatformRaw || existing?.devicePlatform);
  const isBootstrappedAdmin =
    email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL && emailVerified;

  if (!existing) {
    const phone = clampStr(decoded.phone_number || '', 24);
    const created: StoredUser = {
      uid: decoded.uid,
      displayName: clampStr(decoded.name || email.split('@')[0] || 'Support User', 80) || 'Support User',
      phoneNumber: phone,
      phoneNormalized: normalizePhone(phone),
      email: clampStr(email, 160),
      passwordHash: '',
      authProvider: 'google',
      devicePlatform: platform,
      isOnline: true,
      isBlocked: false,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    };
    store.users[decoded.uid] = created;
  } else {
    existing.devicePlatform = platform;
    existing.isOnline = true;
    existing.lastSeenAt = now;
    existing.updatedAt = now;
    if (!existing.email && email) {
      existing.email = clampStr(email, 160);
    }
  }

  if (isBootstrappedAdmin && !store.admins[decoded.uid]) {
    store.admins[decoded.uid] = {
      uid: decoded.uid,
      email: email || BOOTSTRAPPED_ADMIN_EMAIL,
      phoneNumber: store.users[decoded.uid].phoneNumber,
      displayName: store.users[decoded.uid].displayName,
      createdAt: now,
    };
    promotedAdminUids.add(decoded.uid);
  }

  saveStore(store);
  const user = store.users[decoded.uid];
  return {
    user,
    isAdmin: isUserAdminInStore(user.uid, user.email, emailVerified || isBootstrappedAdmin),
  };
}

async function verifyBearerOrCookieToken(token: string): Promise<AuthenticatedUser | null> {
  if (!token) return null;

  // 1. Check server-issued HMAC Bearer token (mobile/password sessions)
  const sessionClaims = verifySessionToken(token);
  if (sessionClaims) {
    const storedUser = store.users[sessionClaims.uid];
    if (!storedUser) return null;
    const isAdmin = isUserAdminInStore(storedUser.uid, storedUser.email, false);
    return {
      uid: storedUser.uid,
      email: storedUser.email,
      emailVerified: false,
      name: storedUser.displayName,
      phoneNumber: storedUser.phoneNumber,
      authProvider: storedUser.authProvider,
      isAdmin,
    };
  }

  // 2. Check Firebase ID token (Google Sign-In sessions; verifyIdToken requires no IAM)
  if (!isValidProject) return null;
  try {
    const decoded = await getAdminAuth().verifyIdToken(token);
    const email = typeof decoded.email === 'string' ? decoded.email : '';
    const emailVerified = decoded.email_verified === true;
    const stored = store.users[decoded.uid];
    const isAdmin = isUserAdminInStore(decoded.uid, email, emailVerified);
    return {
      uid: decoded.uid,
      email,
      emailVerified,
      name:
        stored?.displayName ||
        (typeof decoded.name === 'string' && decoded.name ? decoded.name : email || 'User'),
      phoneNumber: stored?.phoneNumber || (typeof decoded.phone_number === 'string' ? decoded.phone_number : ''),
      authProvider: 'google',
      isAdmin,
    };
  } catch {
    return null;
  }
}

function extractTokenFromRequest(req: Request): string {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE_NAME] || '';
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = extractTokenFromRequest(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const user = await verifyBearerOrCookieToken(token);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired authentication session' });
    return;
  }
  req.user = user;
  req.issuedToken = token;
  next();
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.user?.isAdmin) {
    res.status(403).json({ error: 'Administrator privileges required' });
    return;
  }
  next();
}

function decorateRequestForAdmin(reqItem: StoredSupportRequest) {
  const user = store.users[reqItem.userId];
  return {
    ...reqItem,
    userPhoneFull: user?.phoneNumber || reqItem.userPhoneMasked,
  };
}

// --- WebSocket Signaling & Live Data State ---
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

function broadcastDataUpdate(
  eventType: 'data:requests_updated' | 'data:users_updated' | 'data:messages_updated',
  opts?: { ownerUid?: string; requestId?: string }
) {
  const payload = {
    type: eventType,
    requestId: opts?.requestId ?? null,
    ts: Date.now(),
  };
  for (const c of clients) {
    if (!c.user) continue;
    const isTargetAdmin = c.user.isAdmin;
    const isTargetOwner = Boolean(opts?.ownerUid && c.user.uid === opts.ownerUid);
    const isRoomMember = Boolean(opts?.requestId && c.roomId === opts.requestId);
    if (isTargetAdmin || isTargetOwner || isRoomMember) {
      sendJson(c.ws, payload);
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
  await bootstrapEnvAdminIfConfigured(store);

  const app = express();
  const server = http.createServer(app);
  app.use(express.json({ limit: '128kb' }));

  const allowedOrigins = new Set([
    'https://localhost',
    'http://localhost',
    'http://localhost:3000',
    'capacitor://localhost',
    'https://dolaar.ai.studio',
    'https://ais-pre-htjak7wdnr6rd75gvjacjg-885021119898.asia-east1.run.app',
    'https://ais-dev-htjak7wdnr6rd75gvjacjg-885021119898.asia-east1.run.app',
  ]);

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && (allowedOrigins.has(origin) || origin.endsWith('.asia-east1.run.app'))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'Remote Help Support Signaling & API',
      wsConnections: clients.size,
      activeRooms: rooms.size,
    });
  });

  // Auth Bootstrap Status (returns boolean only, never leaks PII)
  app.get('/api/auth/bootstrap-status', (_req, res) => {
    res.json({
      hasAdmin: Object.keys(store.admins).length > 0,
    });
  });

  // Mobile + Password + Confirm Password Registration
  app.post('/api/auth/register', async (req, res) => {
    const phoneNumber = clampStr(req.body?.phoneNumber, 24);
    const phoneNormalized = normalizePhone(phoneNumber);
    const displayName = clampStr(req.body?.displayName, 80) || phoneNumber || 'Support User';
    const email = clampStr(req.body?.email, 160);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const confirmPassword =
      typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';
    const devicePlatform = sanitizePlatform(req.body?.devicePlatform);

    if (phoneNormalized.length < 7 || phoneNormalized.length > 15) {
      res.status(400).json({ error: 'Please enter a valid mobile number (7 to 15 digits).' });
      return;
    }
    if (password.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }
    if (password !== confirmPassword) {
      res.status(400).json({ error: 'Passwords do not match.' });
      return;
    }

    if (findUserByPhone(store, phoneNormalized)) {
      res.status(409).json({
        error: 'An account with this mobile number already exists. Please sign in.',
      });
      return;
    }

    const now = Date.now();
    const uid = safeId('usr');
    const passwordHash = await hashPassword(password);

    const user: StoredUser = {
      uid,
      displayName,
      phoneNumber,
      phoneNormalized,
      email,
      passwordHash,
      authProvider: 'mobile',
      devicePlatform,
      isOnline: true,
      isBlocked: false,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    };

    store.users[uid] = user;
    saveStore(store);

    const token = signSessionToken(uid, 'mobile');
    setSessionCookie(req, res, token);
    broadcastDataUpdate('data:users_updated');

    res.status(201).json({
      token,
      sessionUser: toSessionUser(user, false),
      profile: toPublicProfile(user),
      privateInfo: toPrivateInfo(user),
    });
  });

  // One-Time First Admin Setup (locked permanently once any admin exists)
  app.post('/api/auth/setup-first-admin', async (req, res) => {
    if (Object.keys(store.admins).length > 0) {
      res.status(403).json({
        error: 'An administrator account is already configured. Ask an existing admin to promote your account.',
      });
      return;
    }

    const displayName = clampStr(req.body?.displayName, 80) || 'Support Admin';
    const phoneNumber = clampStr(req.body?.phoneNumber, 24);
    const phoneNormalized = normalizePhone(phoneNumber);
    const email = clampStr(req.body?.email, 160);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const confirmPassword =
      typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';
    const devicePlatform = sanitizePlatform(req.body?.devicePlatform);

    if (phoneNormalized.length < 7 || phoneNormalized.length > 15) {
      res.status(400).json({ error: 'Please enter a valid mobile number (7 to 15 digits).' });
      return;
    }
    if (password.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }
    if (password !== confirmPassword) {
      res.status(400).json({ error: 'Passwords do not match.' });
      return;
    }

    const now = Date.now();
    let user = findUserByPhone(store, phoneNormalized);
    if (user) {
      const ok = await verifyPassword(password, user.passwordHash);
      if (!ok) {
        res.status(401).json({
          error: 'This mobile number is already registered. Enter its matching password to promote it as first admin.',
        });
        return;
      }
      user.displayName = displayName || user.displayName;
      user.devicePlatform = devicePlatform;
      user.isOnline = true;
      user.lastSeenAt = now;
      user.updatedAt = now;
    } else {
      const uid = safeId('adm');
      const passwordHash = await hashPassword(password);
      user = {
        uid,
        displayName,
        phoneNumber,
        phoneNormalized,
        email,
        passwordHash,
        authProvider: 'mobile',
        devicePlatform,
        isOnline: true,
        isBlocked: false,
        lastSeenAt: now,
        createdAt: now,
        updatedAt: now,
      };
      store.users[uid] = user;
    }

    store.admins[user.uid] = {
      uid: user.uid,
      email: user.email || `${user.uid}@admin.remotehelp.app`,
      phoneNumber: user.phoneNumber,
      displayName: user.displayName,
      createdAt: now,
    };
    promotedAdminUids.add(user.uid);
    saveStore(store);

    const token = signSessionToken(user.uid, 'mobile');
    setSessionCookie(req, res, token);
    broadcastDataUpdate('data:users_updated');

    res.status(201).json({
      token,
      sessionUser: toSessionUser(user, true),
      profile: toPublicProfile(user),
      privateInfo: toPrivateInfo(user),
    });
  });

  // Mobile Number + Password Login
  app.post('/api/auth/login', async (req, res) => {
    const phoneNumber = clampStr(req.body?.phoneNumber, 24);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const devicePlatform = sanitizePlatform(req.body?.devicePlatform);

    const user = findUserByPhone(store, phoneNumber);
    if (!user || !user.passwordHash) {
      res.status(401).json({ error: 'Invalid mobile number or password.' });
      return;
    }

    const ok = await verifyPassword(password, user.passwordHash);
    if (!ok) {
      res.status(401).json({ error: 'Invalid mobile number or password.' });
      return;
    }

    const now = Date.now();
    user.devicePlatform = devicePlatform;
    user.isOnline = true;
    user.lastSeenAt = now;
    user.updatedAt = now;
    saveStore(store);

    const isAdmin = isUserAdminInStore(user.uid, user.email, false);
    const token = signSessionToken(user.uid, 'mobile');
    setSessionCookie(req, res, token);
    broadcastDataUpdate('data:users_updated');

    res.json({
      token,
      sessionUser: toSessionUser(user, isAdmin),
      profile: toPublicProfile(user),
      privateInfo: toPrivateInfo(user),
    });
  });

  // Firebase Google Login Sync (verifies Firebase ID token and syncs user into unified store)
  app.post('/api/auth/firebase-sync', async (req, res) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token || !isValidProject) {
      res.status(401).json({ error: 'Valid Firebase token required' });
      return;
    }

    try {
      const decoded = await getAdminAuth().verifyIdToken(token);
      const { user, isAdmin } = ensureGoogleUserInStore(decoded, req.body?.devicePlatform);
      broadcastDataUpdate('data:users_updated');
      res.json({
        sessionUser: toSessionUser(user, isAdmin),
        profile: toPublicProfile(user),
        privateInfo: toPrivateInfo(user),
      });
    } catch {
      res.status(401).json({ error: 'Firebase token verification failed' });
    }
  });

  // Restore Session from HttpOnly Cookie or Bearer Token
  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    const storedUser = store.users[req.user!.uid];
    if (!storedUser) {
      res.status(401).json({ error: 'Session user not found' });
      return;
    }
    storedUser.isOnline = true;
    storedUser.lastSeenAt = Date.now();
    saveStore(store);

    const freshToken =
      storedUser.authProvider === 'mobile'
        ? signSessionToken(storedUser.uid, 'mobile')
        : req.issuedToken || '';

    res.json({
      token: freshToken,
      sessionUser: toSessionUser(storedUser, req.user!.isAdmin),
      profile: toPublicProfile(storedUser),
      privateInfo: toPrivateInfo(storedUser),
    });
  });

  // Logout
  app.post('/api/auth/logout', (req: AuthedRequest, res) => {
    const token = extractTokenFromRequest(req);
    if (token) {
      const claims = verifySessionToken(token);
      if (claims && store.users[claims.uid]) {
        store.users[claims.uid].isOnline = false;
        store.users[claims.uid].lastSeenAt = Date.now();
        saveStore(store);
      }
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  // Protected Current User Profile Updates (owner only; cannot modify isBlocked or admin role)
  app.patch('/api/users/me', requireAuth, (req: AuthedRequest, res) => {
    const uid = req.user!.uid;
    const stored = store.users[uid];
    if (!stored) {
      res.status(404).json({ error: 'User profile not found' });
      return;
    }

    const now = Date.now();
    if (typeof req.body?.displayName === 'string') {
      const nextName = clampStr(req.body.displayName, 80);
      if (nextName) stored.displayName = nextName;
    }
    if (typeof req.body?.phoneNumber === 'string') {
      const nextPhone = clampStr(req.body.phoneNumber, 24);
      const nextNorm = normalizePhone(nextPhone);
      if (nextPhone && nextNorm.length >= 7) {
        const conflict = findUserByPhone(store, nextNorm);
        if (conflict && conflict.uid !== uid) {
          res.status(409).json({ error: 'This mobile number is already used by another account.' });
          return;
        }
        stored.phoneNumber = nextPhone;
        stored.phoneNormalized = nextNorm;
      }
    }
    if (typeof req.body?.email === 'string') {
      stored.email = clampStr(req.body.email, 160);
    }
    if (typeof req.body?.devicePlatform === 'string') {
      stored.devicePlatform = sanitizePlatform(req.body.devicePlatform);
    }
    if (typeof req.body?.isOnline === 'boolean') {
      stored.isOnline = req.body.isOnline;
    }
    stored.lastSeenAt = now;
    stored.updatedAt = now;
    saveStore(store);

    broadcastDataUpdate('data:users_updated', { ownerUid: uid });
    res.json({
      profile: toPublicProfile(stored),
      privateInfo: toPrivateInfo(stored),
    });
  });

  // Protected Admin: List all Users + Private Mobile Info + Admins
  app.get('/api/users', requireAuth, requireAdmin, (_req, res) => {
    const users = Object.values(store.users)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(toPublicProfile);
    const privateInfos: Record<string, ReturnType<typeof toPrivateInfo>> = {};
    for (const u of Object.values(store.users)) {
      privateInfos[u.uid] = toPrivateInfo(u);
    }
    const admins = Object.values(store.admins);
    res.json({ users, privateInfos, admins });
  });

  // Protected Admin: Block/Unblock User
  app.patch('/api/users/:uid/block', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const targetUid = clampStr(req.params.uid, 128);
    const target = store.users[targetUid];
    if (!target) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    if (targetUid === req.user!.uid) {
      res.status(400).json({ error: 'Cannot block your own admin account' });
      return;
    }
    target.isBlocked = Boolean(req.body?.isBlocked);
    target.updatedAt = Date.now();
    saveStore(store);
    broadcastDataUpdate('data:users_updated', { ownerUid: targetUid });
    res.json({ profile: toPublicProfile(target) });
  });

  // Protected Admin: Reset Mobile User Password
  app.post('/api/users/:uid/reset-password', requireAuth, requireAdmin, async (req, res) => {
    const targetUid = clampStr(req.params.uid, 128);
    const target = store.users[targetUid];
    if (!target) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
    if (newPassword.length < 6) {
      res.status(400).json({ error: 'New password must be at least 6 characters.' });
      return;
    }
    target.passwordHash = await hashPassword(newPassword);
    target.updatedAt = Date.now();
    saveStore(store);
    res.json({ ok: true });
  });

  // Protected Admin: Grant/Revoke Admin Role
  app.post('/api/admin/roles', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const uid = clampStr(req.body?.uid, 128);
    const grant = req.body?.grant !== false;
    if (!uid || !/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
      res.status(400).json({ error: 'Invalid uid' });
      return;
    }
    const target = store.users[uid];
    if (!target) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    if (grant) {
      store.admins[uid] = {
        uid,
        email: target.email || `${uid}@admin.remotehelp.app`,
        phoneNumber: target.phoneNumber,
        displayName: target.displayName,
        createdAt: store.admins[uid]?.createdAt || Date.now(),
      };
      promotedAdminUids.add(uid);
    } else {
      if (target.email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL) {
        res.status(400).json({ error: 'Primary bootstrapped admin cannot be revoked.' });
        return;
      }
      if (uid === req.user!.uid && Object.keys(store.admins).length <= 1) {
        res.status(400).json({ error: 'Cannot remove the last administrator.' });
        return;
      }
      delete store.admins[uid];
      promotedAdminUids.delete(uid);
    }
    saveStore(store);
    broadcastDataUpdate('data:users_updated', { ownerUid: uid });
    res.json({ ok: true, uid, grant, admins: Object.values(store.admins) });
  });

  // Sync promoted admin UIDs for WebSocket signaling access (kept for backwards compatibility)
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

  // Protected Support Requests: List (Admin sees all + full mobile; User sees own only)
  app.get('/api/support-requests', requireAuth, (req: AuthedRequest, res) => {
    const all = Object.values(store.supportRequests).sort((a, b) => b.createdAt - a.createdAt);
    if (req.user!.isAdmin) {
      res.json({ requests: all.slice(0, 100).map(decorateRequestForAdmin) });
      return;
    }
    const mine = all.filter((r) => r.userId === req.user!.uid).slice(0, 50);
    res.json({ requests: mine });
  });

  // Protected Support Requests: Create
  app.post('/api/support-requests', requireAuth, (req: AuthedRequest, res) => {
    const uid = req.user!.uid;
    const user = store.users[uid];
    if (!user) {
      res.status(404).json({ error: 'User profile not found' });
      return;
    }
    if (user.isBlocked) {
      res.status(403).json({ error: 'Your account is currently restricted from creating support requests.' });
      return;
    }

    const phone = clampStr(req.body?.phoneNumber || user.phoneNumber, 24);
    const normPhone = normalizePhone(phone);
    if (normPhone.length < 7) {
      res.status(400).json({ error: 'Please enter a valid mobile number so the support admin can assist you.' });
      return;
    }

    const now = Date.now();
    if (phone && !user.phoneNumber) {
      user.phoneNumber = phone;
      user.phoneNormalized = normPhone;
      user.updatedAt = now;
    }

    const requestId = safeId('req');
    const created: StoredSupportRequest = {
      requestId,
      userId: uid,
      userDisplayName: clampStr(req.body?.userDisplayName || user.displayName, 80) || 'Support User',
      userPhoneMasked: maskPhone(phone),
      issueTitle: clampStr(req.body?.issueTitle, 120) || 'Technical Assistance Needed',
      issueDescription: clampStr(req.body?.issueDescription, 1000),
      deviceType: sanitizePlatform(req.body?.deviceType || user.devicePlatform),
      status: 'pending',
      adminId: '',
      adminName: '',
      consentGranted: false,
      screenSharingActive: false,
      voiceActive: false,
      rejectionReason: '',
      durationSeconds: 0,
      startedAtMs: 0,
      endedAtMs: 0,
      createdAt: now,
      updatedAt: now,
    };

    store.supportRequests[requestId] = created;
    saveStore(store);
    broadcastDataUpdate('data:requests_updated', { ownerUid: uid, requestId });

    res.status(201).json({ request: created });
  });

  // Protected Support Requests: State Transitions
  app.patch('/api/support-requests/:requestId', requireAuth, (req: AuthedRequest, res) => {
    const requestId = clampStr(req.params.requestId, 128);
    const existing = store.supportRequests[requestId];
    if (!existing) {
      res.status(404).json({ error: 'Support request not found' });
      return;
    }

    const actor = req.user!;
    const isOwner = existing.userId === actor.uid;
    if (!actor.isAdmin && !isOwner) {
      res.status(403).json({ error: 'Not authorized to update this support request' });
      return;
    }

    const action = clampStr(req.body?.action, 40);
    const now = Date.now();

    if (action === 'accept') {
      if (!actor.isAdmin) {
        res.status(403).json({ error: 'Only admins can accept requests' });
        return;
      }
      if (existing.status !== 'pending') {
        res.status(400).json({ error: 'Only pending requests can be accepted' });
        return;
      }
      existing.status = 'accepted';
      existing.adminId = actor.uid;
      existing.adminName = clampStr(actor.name, 80) || 'Support Admin';
    } else if (action === 'reject') {
      if (!actor.isAdmin) {
        res.status(403).json({ error: 'Only admins can reject requests' });
        return;
      }
      if (existing.status !== 'pending') {
        res.status(400).json({ error: 'Only pending requests can be rejected' });
        return;
      }
      existing.status = 'rejected';
      existing.adminId = actor.uid;
      existing.adminName = clampStr(actor.name, 80) || 'Support Admin';
      existing.rejectionReason =
        clampStr(req.body?.reason, 300) || 'Declined by support administrator';
      existing.endedAtMs = now;
    } else if (action === 'consent_start') {
      if (!isOwner) {
        res.status(403).json({ error: 'Only the session owner can grant screen-sharing consent' });
        return;
      }
      if (existing.status !== 'accepted' && existing.status !== 'sharing_active') {
        res.status(400).json({ error: 'Request must be accepted by an admin before sharing' });
        return;
      }
      existing.status = 'sharing_active';
      existing.consentGranted = true;
      existing.screenSharingActive = true;
      existing.voiceActive = Boolean(req.body?.voiceActive);
      const startedAtMs = Number(req.body?.startedAtMs);
      existing.startedAtMs =
        Number.isFinite(startedAtMs) && startedAtMs > 0 ? Math.floor(startedAtMs) : now;
    } else if (action === 'stop_sharing') {
      if (!isOwner && !actor.isAdmin) {
        res.status(403).json({ error: 'Not authorized' });
        return;
      }
      if (existing.status !== 'accepted' && existing.status !== 'sharing_active') {
        res.status(400).json({ error: 'Session is not active' });
        return;
      }
      const dur = Number(req.body?.durationSeconds);
      existing.status = 'accepted';
      existing.screenSharingActive = false;
      if (typeof req.body?.voiceActive === 'boolean') {
        existing.voiceActive = req.body.voiceActive;
      }
      existing.durationSeconds = Number.isFinite(dur)
        ? Math.max(0, Math.min(86400, Math.floor(dur)))
        : existing.durationSeconds;
      existing.endedAtMs = now;
    } else if (action === 'voice_state') {
      if (!isOwner && !actor.isAdmin) {
        res.status(403).json({ error: 'Not authorized' });
        return;
      }
      if (existing.status !== 'accepted' && existing.status !== 'sharing_active') {
        res.status(400).json({ error: 'Session is not active' });
        return;
      }
      existing.voiceActive = Boolean(req.body?.voiceActive);
      if (existing.startedAtMs === 0 && Number.isFinite(Number(req.body?.startedAtMs))) {
        existing.startedAtMs = Math.max(0, Math.floor(Number(req.body.startedAtMs)));
      }
    } else if (action === 'end') {
      if (existing.status === 'completed' || existing.status === 'cancelled' || existing.status === 'rejected') {
        res.json({ request: existing });
        return;
      }
      const dur = Number(req.body?.durationSeconds);
      const targetStatus =
        existing.status === 'pending' && isOwner && req.body?.targetStatus === 'cancelled'
          ? 'cancelled'
          : 'completed';
      existing.status = targetStatus;
      existing.screenSharingActive = false;
      existing.voiceActive = false;
      existing.durationSeconds = Number.isFinite(dur)
        ? Math.max(0, Math.min(86400, Math.floor(dur)))
        : existing.durationSeconds;
      existing.endedAtMs = now;
    } else {
      res.status(400).json({ error: 'Unsupported action' });
      return;
    }

    existing.updatedAt = now;
    saveStore(store);
    broadcastDataUpdate('data:requests_updated', { ownerUid: existing.userId, requestId });

    res.json({
      request: actor.isAdmin ? decorateRequestForAdmin(existing) : existing,
    });
  });

  // Protected Support Messages: List & Create
  app.get('/api/support-requests/:requestId/messages', requireAuth, (req: AuthedRequest, res) => {
    const requestId = clampStr(req.params.requestId, 128);
    const parent = store.supportRequests[requestId];
    if (!parent) {
      res.status(404).json({ error: 'Support request not found' });
      return;
    }
    if (!req.user!.isAdmin && parent.userId !== req.user!.uid) {
      res.status(403).json({ error: 'Not authorized to view session messages' });
      return;
    }
    const msgs = (store.messages[requestId] || []).slice(-200);
    res.json({ messages: msgs });
  });

  app.post('/api/support-requests/:requestId/messages', requireAuth, (req: AuthedRequest, res) => {
    const requestId = clampStr(req.params.requestId, 128);
    const parent = store.supportRequests[requestId];
    if (!parent) {
      res.status(404).json({ error: 'Support request not found' });
      return;
    }
    const isOwner = parent.userId === req.user!.uid;
    if (!req.user!.isAdmin && !isOwner) {
      res.status(403).json({ error: 'Not authorized to send messages in this session' });
      return;
    }
    if (parent.status === 'completed' || parent.status === 'cancelled' || parent.status === 'rejected') {
      res.status(400).json({ error: 'Cannot post messages to a closed session' });
      return;
    }

    const text = clampStr(req.body?.text, 2000);
    if (!text) {
      res.status(400).json({ error: 'Message text cannot be empty' });
      return;
    }

    const requestedRole = req.body?.senderRole === 'admin' ? 'admin' : 'user';
    if (requestedRole === 'admin' && !req.user!.isAdmin) {
      res.status(403).json({ error: 'Admin privileges required for admin role message' });
      return;
    }

    const msg: StoredSupportMessage = {
      messageId: safeId('msg'),
      requestId,
      senderId: req.user!.uid,
      senderName: clampStr(req.user!.name, 80) || 'User',
      senderRole: requestedRole,
      text,
      createdAt: Date.now(),
    };

    if (!store.messages[requestId]) {
      store.messages[requestId] = [];
    }
    store.messages[requestId].push(msg);
    saveStore(store);
    broadcastDataUpdate('data:messages_updated', { ownerUid: parent.userId, requestId });

    res.status(201).json({ message: msg });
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
        const verifiedUser = await verifyBearerOrCookieToken(token);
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
        const storedReq = store.supportRequests[requestId];
        if (client.role === 'admin') {
          if (!client.user.isAdmin) {
            sendJson(ws, { type: 'ws:error', message: 'Admin privileges required' });
            return;
          }
          room.adminUid = client.user.uid;
        } else {
          if (storedReq && storedReq.userId !== client.user.uid) {
            sendJson(ws, { type: 'ws:error', message: 'Room belongs to another user' });
            return;
          }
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
