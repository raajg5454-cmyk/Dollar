import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, '.data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');
const SECRET_PATH = path.join(DATA_DIR, '.session-secret');

export type DevicePlatform = 'android_apk' | 'android_web' | 'desktop_web' | 'ios_web';
export type SupportStatus =
  | 'pending'
  | 'accepted'
  | 'rejected'
  | 'sharing_active'
  | 'completed'
  | 'cancelled';

export interface StoredUser {
  uid: string;
  displayName: string;
  phoneNumber: string;
  phoneNormalized: string;
  email: string;
  passwordHash: string; // scrypt "salt:hex" or "" for Google-only accounts
  authProvider: 'mobile' | 'google';
  devicePlatform: DevicePlatform;
  isOnline: boolean;
  isBlocked: boolean;
  lastSeenAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface StoredAdmin {
  uid: string;
  email: string;
  phoneNumber: string;
  displayName: string;
  createdAt: number;
}

export interface StoredSupportRequest {
  requestId: string;
  userId: string;
  userDisplayName: string;
  userPhoneMasked: string;
  issueTitle: string;
  issueDescription: string;
  deviceType: DevicePlatform;
  status: SupportStatus;
  adminId: string;
  adminName: string;
  consentGranted: boolean;
  screenSharingActive: boolean;
  voiceActive: boolean;
  rejectionReason: string;
  durationSeconds: number;
  startedAtMs: number;
  endedAtMs: number;
  createdAt: number;
  updatedAt: number;
}

export interface StoredSupportMessage {
  messageId: string;
  requestId: string;
  senderId: string;
  senderName: string;
  senderRole: 'user' | 'admin';
  text: string;
  createdAt: number;
}

export interface ServerDataStore {
  users: Record<string, StoredUser>;
  admins: Record<string, StoredAdmin>;
  supportRequests: Record<string, StoredSupportRequest>;
  messages: Record<string, StoredSupportMessage[]>;
}

const VALID_PLATFORMS = new Set<DevicePlatform>([
  'android_apk',
  'android_web',
  'desktop_web',
  'ios_web',
]);

export function sanitizePlatform(val: unknown): DevicePlatform {
  if (typeof val === 'string' && VALID_PLATFORMS.has(val as DevicePlatform)) {
    return val as DevicePlatform;
  }
  return 'desktop_web';
}

export function normalizePhone(phone: string): string {
  return phone.replace(/[^\d]/g, '').slice(0, 15);
}

export function maskPhone(phone: string): string {
  const cleaned = phone.replace(/\s+/g, '');
  if (!cleaned) return '';
  if (cleaned.length <= 4) return cleaned;
  return `${'*'.repeat(Math.max(2, cleaned.length - 4))}${cleaned.slice(-4)}`;
}

export function clampStr(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

export function safeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function loadOrCreateSessionSecret(): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
    return process.env.SESSION_SECRET;
  }
  ensureDataDir();
  if (fs.existsSync(SECRET_PATH)) {
    try {
      const existing = fs.readFileSync(SECRET_PATH, 'utf8').trim();
      if (existing.length >= 32) return existing;
    } catch {
      // recreate below
    }
  }
  const created = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(SECRET_PATH, created, { mode: 0o600 });
  return created;
}

const SESSION_SECRET = loadOrCreateSessionSecret();
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function loadStore(): ServerDataStore {
  ensureDataDir();
  if (!fs.existsSync(STORE_PATH)) {
    return { users: {}, admins: {}, supportRequests: {}, messages: {} };
  }
  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<ServerDataStore>;
    return {
      users: parsed.users && typeof parsed.users === 'object' ? parsed.users : {},
      admins: parsed.admins && typeof parsed.admins === 'object' ? parsed.admins : {},
      supportRequests:
        parsed.supportRequests && typeof parsed.supportRequests === 'object'
          ? parsed.supportRequests
          : {},
      messages: parsed.messages && typeof parsed.messages === 'object' ? parsed.messages : {},
    };
  } catch (err) {
    console.error('Failed to read store.json, starting fresh:', err);
    return { users: {}, admins: {}, supportRequests: {}, messages: {} };
  }
}

export function saveStore(store: ServerDataStore): void {
  ensureDataDir();
  const tmpPath = `${STORE_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), { mode: 0o600 });
  fs.renameSync(tmpPath, STORE_PATH);
}

export function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) return reject(err);
      resolve(`${salt}:${derivedKey.toString('hex')}`);
    });
  });
}

export function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (!storedHash || !storedHash.includes(':')) return Promise.resolve(false);
  const [salt, expectedHex] = storedHash.split(':');
  if (!salt || !expectedHex) return Promise.resolve(false);
  return new Promise((resolve) => {
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) return resolve(false);
      const expectedBuf = Buffer.from(expectedHex, 'hex');
      if (expectedBuf.length !== derivedKey.length) return resolve(false);
      resolve(crypto.timingSafeEqual(expectedBuf, derivedKey));
    });
  });
}

export interface SessionTokenClaims {
  uid: string;
  authProvider: 'mobile' | 'google';
  iat: number;
  exp: number;
}

export function signSessionToken(uid: string, authProvider: 'mobile' | 'google' = 'mobile'): string {
  const now = Date.now();
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'RHS' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      uid,
      authProvider,
      iat: now,
      exp: now + TOKEN_TTL_MS,
    } satisfies SessionTokenClaims)
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${sig}`;
}

export function verifySessionToken(token: string): SessionTokenClaims | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  if (!header || !payload || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const claims = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8')
    ) as SessionTokenClaims;
    if (!claims.uid || typeof claims.exp !== 'number' || claims.exp < Date.now()) {
      return null;
    }
    return claims;
  } catch {
    return null;
  }
}

export function findUserByPhone(store: ServerDataStore, rawPhone: string): StoredUser | null {
  const norm = normalizePhone(rawPhone);
  if (!norm) return null;
  for (const user of Object.values(store.users)) {
    if (user.phoneNormalized === norm) {
      return user;
    }
    // Also match 10-digit Indian/local number with or without country code prefix if >=10 digits
    if (norm.length >= 10 && user.phoneNormalized.length >= 10) {
      if (norm.slice(-10) === user.phoneNormalized.slice(-10)) {
        return user;
      }
    }
  }
  return null;
}

export function toPublicProfile(u: StoredUser) {
  return {
    uid: u.uid,
    displayName: u.displayName,
    devicePlatform: u.devicePlatform,
    isOnline: u.isOnline,
    isBlocked: u.isBlocked,
    lastSeenAt: u.lastSeenAt,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}

export function toPrivateInfo(u: StoredUser) {
  return {
    uid: u.uid,
    phoneNumber: u.phoneNumber,
    email: u.email,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}

export function toSessionUser(u: StoredUser, isAdmin: boolean) {
  return {
    uid: u.uid,
    displayName: u.displayName,
    phoneNumber: u.phoneNumber,
    email: u.email,
    authProvider: u.authProvider,
    isAdmin,
  };
}

export async function bootstrapEnvAdminIfConfigured(store: ServerDataStore): Promise<void> {
  const rawPhone = clampStr(process.env.ADMIN_BOOTSTRAP_PHONE, 24);
  const rawPassword = typeof process.env.ADMIN_BOOTSTRAP_PASSWORD === 'string'
    ? process.env.ADMIN_BOOTSTRAP_PASSWORD
    : '';
  const rawName = clampStr(process.env.ADMIN_BOOTSTRAP_NAME, 80) || 'Support Admin';

  if (!rawPhone || rawPassword.length < 6) return;
  const norm = normalizePhone(rawPhone);
  if (norm.length < 7) return;

  const now = Date.now();
  let user = findUserByPhone(store, norm);
  const passwordHash = await hashPassword(rawPassword);

  if (!user) {
    const uid = `adm_${norm}`;
    user = {
      uid,
      displayName: rawName,
      phoneNumber: rawPhone,
      phoneNormalized: norm,
      email: '',
      passwordHash,
      authProvider: 'mobile',
      devicePlatform: 'desktop_web',
      isOnline: false,
      isBlocked: false,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    };
    store.users[uid] = user;
  } else {
    user.passwordHash = passwordHash;
    user.updatedAt = now;
  }

  store.admins[user.uid] = {
    uid: user.uid,
    email: user.email || `${user.uid}@admin.remotehelp.app`,
    phoneNumber: user.phoneNumber,
    displayName: user.displayName,
    createdAt: store.admins[user.uid]?.createdAt || now,
  };
  saveStore(store);
}
