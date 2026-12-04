import {
  AdminUser,
  AppSessionUser,
  detectDevicePlatform,
  maskPhoneNumber,
  normalizePhoneDigits,
  SupportMessage,
  SupportRequest,
  UserPrivateInfo,
  UserProfile,
} from '../types';
import { apiUrl } from '../utils/apiBase';
import { signalingService } from './signalingService';

const LOCAL_USERS_STORAGE_KEY = 'rhs_local_users_v1';
const LOCAL_SESSION_STORAGE_KEY = 'rhs_local_session_v1';
const LOCAL_REQUESTS_STORAGE_KEY = 'rhs_local_requests_v1';
const LOCAL_MESSAGES_STORAGE_KEY = 'rhs_local_messages_v1';
const ADMIN_PHONE_NORMALIZED = '8601148025';

interface LocalUserRecord {
  uid: string;
  phoneNumber: string;
  phoneNormalized: string;
  password: string;
  displayName: string;
  isAdmin: boolean;
  isBlocked?: boolean;
  isOnline?: boolean;
  devicePlatform?: UserProfile['devicePlatform'];
  token?: string;
  createdAt: number;
  updatedAt: number;
}

// Keep Bearer session token in memory when synced with signaling backend
let memoryBearerToken: string | null = null;
// Cached backend capability check so Vercel/static deploys avoid repeated 404 console spam
let backendSupportState: 'unknown' | 'available' | 'unavailable' = 'unknown';

export interface AuthSessionPayload {
  token?: string;
  sessionUser: AppSessionUser;
  profile: UserProfile;
  privateInfo: UserPrivateInfo;
}

type SessionListener = (payload: AuthSessionPayload | null) => void;
const sessionListeners = new Set<SessionListener>();
const dataChangeListeners = new Set<() => void>();
let currentSession: AuthSessionPayload | null = null;

const localChannel =
  typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('rhs_local_data_v1') : null;

if (localChannel) {
  localChannel.onmessage = () => {
    notifyDataChangeListeners();
  };
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (evt) => {
    if (
      evt.key === LOCAL_USERS_STORAGE_KEY ||
      evt.key === LOCAL_REQUESTS_STORAGE_KEY ||
      evt.key === LOCAL_MESSAGES_STORAGE_KEY
    ) {
      notifyDataChangeListeners();
    }
  });
}

function notifyDataChangeListeners(broadcast = false) {
  for (const cb of dataChangeListeners) {
    cb();
  }
  if (broadcast && localChannel) {
    try {
      localChannel.postMessage({ ts: Date.now() });
    } catch {
      // ignore broadcast errors
    }
  }
}

function notifySessionListeners(next: AuthSessionPayload | null) {
  currentSession = next;
  for (const cb of sessionListeners) {
    cb(next);
  }
}

export function onAppSessionChange(cb: SessionListener): () => void {
  sessionListeners.add(cb);
  cb(currentSession);
  return () => {
    sessionListeners.delete(cb);
  };
}

export function getCurrentAppSession(): AuthSessionPayload | null {
  return currentSession;
}

export async function getActiveAuthToken(): Promise<string | null> {
  if (memoryBearerToken) {
    return memoryBearerToken;
  }
  if (currentSession?.token) {
    return currentSession.token;
  }
  return null;
}

function readStorageJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined' || !window.localStorage) return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as T;
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStorageJson<T>(key: string, value: T) {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

function readLocalUsers(): Record<string, LocalUserRecord> {
  const parsed = readStorageJson<Record<string, LocalUserRecord>>(LOCAL_USERS_STORAGE_KEY, {});
  return parsed && typeof parsed === 'object' ? parsed : {};
}

function writeLocalUsers(users: Record<string, LocalUserRecord>) {
  writeStorageJson(LOCAL_USERS_STORAGE_KEY, users);
}

function readLocalRequests(): Record<string, SupportRequest> {
  const parsed = readStorageJson<Record<string, SupportRequest>>(LOCAL_REQUESTS_STORAGE_KEY, {});
  return parsed && typeof parsed === 'object' ? parsed : {};
}

function writeLocalRequests(requests: Record<string, SupportRequest>) {
  writeStorageJson(LOCAL_REQUESTS_STORAGE_KEY, requests);
}

function readLocalMessages(): Record<string, SupportMessage[]> {
  const parsed = readStorageJson<Record<string, SupportMessage[]>>(LOCAL_MESSAGES_STORAGE_KEY, {});
  return parsed && typeof parsed === 'object' ? parsed : {};
}

function writeLocalMessages(messages: Record<string, SupportMessage[]>) {
  writeStorageJson(LOCAL_MESSAGES_STORAGE_KEY, messages);
}

function writeLocalSession(payload: AuthSessionPayload | null) {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (!payload) {
      window.localStorage.removeItem(LOCAL_SESSION_STORAGE_KEY);
    } else {
      window.localStorage.setItem(LOCAL_SESSION_STORAGE_KEY, JSON.stringify(payload));
    }
  } catch {
    // ignore storage errors
  }
}

function readLocalSession(): AuthSessionPayload | null {
  const parsed = readStorageJson<AuthSessionPayload | null>(LOCAL_SESSION_STORAGE_KEY, null);
  if (parsed && parsed.sessionUser && parsed.sessionUser.uid) {
    return parsed;
  }
  return null;
}

function buildPayloadFromLocalRecord(record: LocalUserRecord): AuthSessionPayload {
  const platform = record.devicePlatform || detectDevicePlatform();
  const displayName = record.displayName || record.phoneNumber;
  return {
    token: record.token || `local_${record.uid}`,
    sessionUser: {
      uid: record.uid,
      displayName,
      phoneNumber: record.phoneNumber,
      email: '',
      authProvider: 'mobile',
      isAdmin: record.isAdmin,
    },
    profile: {
      uid: record.uid,
      displayName,
      devicePlatform: platform,
      isOnline: record.isOnline ?? true,
      isBlocked: Boolean(record.isBlocked),
      lastSeenAt: record.updatedAt,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    },
    privateInfo: {
      uid: record.uid,
      phoneNumber: record.phoneNumber,
      email: '',
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    },
  };
}

async function isBackendReachable(): Promise<boolean> {
  if (backendSupportState === 'available') return true;
  if (backendSupportState === 'unavailable') return false;
  try {
    const res = await fetch(apiUrl('/api/health'), {
      method: 'GET',
      credentials: 'include',
      redirect: 'manual',
    });
    const ct = res.headers.get('content-type') || '';
    if (res.ok && ct.includes('application/json')) {
      backendSupportState = 'available';
      return true;
    }
  } catch {
    // offline or static host
  }
  backendSupportState = 'unavailable';
  return false;
}

async function tryOptionalBackendAuth(
  endpoint: '/api/auth/register' | '/api/auth/login',
  body: Record<string, unknown>
): Promise<AuthSessionPayload | null> {
  const available = await isBackendReachable();
  if (!available) return null;
  try {
    const res = await fetch(apiUrl(endpoint), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      redirect: 'manual',
      body: JSON.stringify(body),
    });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) {
      return null;
    }
    const data = (await res.json().catch(() => null)) as AuthSessionPayload | null;
    if (data && data.sessionUser && data.sessionUser.uid) {
      return data;
    }
    return null;
  } catch {
    return null;
  }
}

async function tryOptionalApi<T>(url: string, init: RequestInit = {}): Promise<T | null> {
  const available = await isBackendReachable();
  if (!available) return null;

  const token = await getActiveAuthToken();
  if (!token || token.startsWith('local_')) {
    return null;
  }

  const headers = new Headers(init.headers || {});
  if (!headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  try {
    const resolvedUrl = url.startsWith('http') ? url : apiUrl(url);
    const res = await fetch(resolvedUrl, {
      ...init,
      headers,
      credentials: 'include',
      redirect: 'manual',
    });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) {
      return null;
    }
    return (await res.json().catch(() => null)) as T | null;
  } catch {
    return null;
  }
}

// --- Authentication (100% LocalStorage + Optional Silent Backend Sync) ---

export async function registerWithMobile(params: {
  phoneNumber: string;
  password: string;
  confirmPassword: string;
}): Promise<AuthSessionPayload> {
  const cleanPhone = params.phoneNumber.trim();
  const phoneNormalized = normalizePhoneDigits(cleanPhone);

  if (phoneNormalized.length < 7 || phoneNormalized.length > 15) {
    throw new Error('Please enter a valid phone number (7 to 15 digits).');
  }
  if (!params.password) {
    throw new Error('Please enter a password.');
  }
  if (params.password !== params.confirmPassword) {
    throw new Error('Password and Confirm Password do not match.');
  }

  const users = readLocalUsers();
  const now = Date.now();
  const existing = users[phoneNormalized];
  const isAdminAccount = existing?.isAdmin || phoneNormalized === ADMIN_PHONE_NORMALIZED;

  const record: LocalUserRecord = existing
    ? {
        ...existing,
        phoneNumber: cleanPhone,
        password: params.password,
        isAdmin: isAdminAccount,
        isOnline: true,
        devicePlatform: detectDevicePlatform(),
        updatedAt: now,
      }
    : {
        uid: `usr_${phoneNormalized}_${now}`,
        phoneNumber: cleanPhone,
        phoneNormalized,
        password: params.password,
        displayName: cleanPhone,
        isAdmin: isAdminAccount,
        isBlocked: false,
        isOnline: true,
        devicePlatform: detectDevicePlatform(),
        createdAt: now,
        updatedAt: now,
      };

  users[phoneNormalized] = record;
  writeLocalUsers(users);

  const localPayload = buildPayloadFromLocalRecord(record);
  memoryBearerToken = localPayload.token || null;
  writeLocalSession(localPayload);
  notifySessionListeners(localPayload);
  notifyDataChangeListeners(true);

  // Optional silent backend sync (never fails registration if backend is absent like on Vercel)
  void tryOptionalBackendAuth('/api/auth/register', {
    phoneNumber: cleanPhone,
    displayName: cleanPhone,
    password: params.password,
    confirmPassword: params.confirmPassword,
    devicePlatform: detectDevicePlatform(),
  }).then((serverPayload) => {
    if (serverPayload) {
      const updatedUsers = readLocalUsers();
      updatedUsers[phoneNormalized] = {
        ...record,
        uid: serverPayload.sessionUser.uid,
        isAdmin: serverPayload.sessionUser.isAdmin,
        token: serverPayload.token,
        updatedAt: Date.now(),
      };
      writeLocalUsers(updatedUsers);
      memoryBearerToken = serverPayload.token || null;
      writeLocalSession(serverPayload);
      notifySessionListeners(serverPayload);
      notifyDataChangeListeners(true);
    }
  });

  return localPayload;
}

export async function loginWithMobile(params: {
  phoneNumber: string;
  password: string;
}): Promise<AuthSessionPayload> {
  const cleanPhone = params.phoneNumber.trim();
  const phoneNormalized = normalizePhoneDigits(cleanPhone);

  if (phoneNormalized.length < 7 || phoneNormalized.length > 15) {
    throw new Error('Please enter a valid phone number (7 to 15 digits).');
  }
  if (!params.password) {
    throw new Error('Please enter your password.');
  }

  const users = readLocalUsers();
  const localMatch = users[phoneNormalized];

  if (localMatch) {
    if (localMatch.password !== params.password) {
      throw new Error('Invalid phone number or password.');
    }
    localMatch.isOnline = true;
    localMatch.updatedAt = Date.now();
    users[phoneNormalized] = localMatch;
    writeLocalUsers(users);

    const localPayload = buildPayloadFromLocalRecord(localMatch);
    memoryBearerToken = localPayload.token || null;
    writeLocalSession(localPayload);
    notifySessionListeners(localPayload);
    notifyDataChangeListeners(true);

    void tryOptionalBackendAuth('/api/auth/login', {
      phoneNumber: cleanPhone,
      password: params.password,
      devicePlatform: detectDevicePlatform(),
    }).then((serverPayload) => {
      if (serverPayload && serverPayload.token) {
        const latestUsers = readLocalUsers();
        if (latestUsers[phoneNormalized]) {
          latestUsers[phoneNormalized].token = serverPayload.token;
          latestUsers[phoneNormalized].uid = serverPayload.sessionUser.uid;
          latestUsers[phoneNormalized].isAdmin = serverPayload.sessionUser.isAdmin;
          writeLocalUsers(latestUsers);
        }
        memoryBearerToken = serverPayload.token;
        writeLocalSession(serverPayload);
        notifySessionListeners(serverPayload);
      }
    });

    return localPayload;
  }

  // Optional silent server check if user was provisioned on backend
  const serverPayload = await tryOptionalBackendAuth('/api/auth/login', {
    phoneNumber: cleanPhone,
    password: params.password,
    devicePlatform: detectDevicePlatform(),
  });

  if (serverPayload) {
    const now = Date.now();
    users[phoneNormalized] = {
      uid: serverPayload.sessionUser.uid,
      phoneNumber: cleanPhone,
      phoneNormalized,
      password: params.password,
      displayName: serverPayload.sessionUser.displayName || cleanPhone,
      isAdmin: serverPayload.sessionUser.isAdmin,
      isOnline: true,
      devicePlatform: detectDevicePlatform(),
      token: serverPayload.token,
      createdAt: now,
      updatedAt: now,
    };
    writeLocalUsers(users);
    memoryBearerToken = serverPayload.token || null;
    writeLocalSession(serverPayload);
    notifySessionListeners(serverPayload);
    notifyDataChangeListeners(true);
    return serverPayload;
  }

  throw new Error('Invalid phone number or password.');
}

export async function restoreServerSession(): Promise<AuthSessionPayload | null> {
  const localSession = readLocalSession();
  if (localSession) {
    memoryBearerToken = localSession.token || null;
    notifySessionListeners(localSession);
    return localSession;
  }

  if (!(await isBackendReachable())) {
    return null;
  }

  try {
    const res = await fetch(apiUrl('/api/auth/me'), {
      method: 'GET',
      credentials: 'include',
      redirect: 'manual',
    });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) return null;
    const data = (await res.json()) as AuthSessionPayload;
    if (data.token) {
      memoryBearerToken = data.token;
    }
    writeLocalSession(data);
    notifySessionListeners(data);
    return data;
  } catch {
    return null;
  }
}

export async function logoutUnified(): Promise<void> {
  memoryBearerToken = null;
  writeLocalSession(null);
  notifySessionListeners(null);
  if (await isBackendReachable()) {
    try {
      await fetch(apiUrl('/api/auth/logout'), {
        method: 'POST',
        credentials: 'include',
        redirect: 'manual',
      });
    } catch {
      // ignore network failures during logout
    }
  }
}

// --- Profile & User Management ---

export async function updateUserPresence(isOnline: boolean): Promise<void> {
  if (currentSession) {
    const users = readLocalUsers();
    const norm = normalizePhoneDigits(currentSession.sessionUser.phoneNumber);
    if (users[norm]) {
      users[norm].isOnline = isOnline;
      users[norm].updatedAt = Date.now();
      writeLocalUsers(users);
      notifyDataChangeListeners(true);
    }
  }
  await tryOptionalApi('/api/users/me', {
    method: 'PATCH',
    body: JSON.stringify({ isOnline }),
  });
}

export async function updateUserAccountDetails(
  phoneNumber: string
): Promise<{ profile: UserProfile; privateInfo: UserPrivateInfo }> {
  const cleanPhone = phoneNumber.trim();
  const normalized = normalizePhoneDigits(cleanPhone);

  if (normalized.length < 7 || normalized.length > 15) {
    throw new Error('Please enter a valid phone number (7 to 15 digits).');
  }

  if (!currentSession) {
    throw new Error('No active session.');
  }

  const users = readLocalUsers();
  const oldNorm = normalizePhoneDigits(currentSession.sessionUser.phoneNumber);
  const existing = users[oldNorm];
  if (existing) {
    delete users[oldNorm];
    users[normalized] = {
      ...existing,
      phoneNumber: cleanPhone,
      phoneNormalized: normalized,
      displayName: cleanPhone,
      updatedAt: Date.now(),
    };
    writeLocalUsers(users);
  }

  const updatedPayload: AuthSessionPayload = {
    ...currentSession,
    sessionUser: {
      ...currentSession.sessionUser,
      displayName: cleanPhone,
      phoneNumber: cleanPhone,
    },
    profile: {
      ...currentSession.profile,
      displayName: cleanPhone,
      updatedAt: Date.now(),
    },
    privateInfo: {
      ...currentSession.privateInfo,
      phoneNumber: cleanPhone,
      updatedAt: Date.now(),
    },
  };
  writeLocalSession(updatedPayload);
  notifySessionListeners(updatedPayload);
  notifyDataChangeListeners(true);

  const serverRes = await tryOptionalApi<{ profile: UserProfile; privateInfo: UserPrivateInfo }>(
    '/api/users/me',
    {
      method: 'PATCH',
      body: JSON.stringify({ displayName: cleanPhone, phoneNumber: cleanPhone, email: '' }),
    }
  );
  return serverRes || { profile: updatedPayload.profile, privateInfo: updatedPayload.privateInfo };
}

export async function setUserBlockedStatus(userId: string, isBlocked: boolean): Promise<void> {
  const users = readLocalUsers();
  for (const key of Object.keys(users)) {
    if (users[key].uid === userId) {
      users[key].isBlocked = isBlocked;
      users[key].updatedAt = Date.now();
    }
  }
  writeLocalUsers(users);
  notifyDataChangeListeners(true);

  await tryOptionalApi(`/api/users/${encodeURIComponent(userId)}/block`, {
    method: 'PATCH',
    body: JSON.stringify({ isBlocked }),
  });
}

export async function resetUserPasswordAdmin(
  userId: string,
  newPassword: string
): Promise<void> {
  if (!newPassword || newPassword.length < 4) {
    throw new Error('New password must be at least 4 characters.');
  }
  const users = readLocalUsers();
  for (const key of Object.keys(users)) {
    if (users[key].uid === userId) {
      users[key].password = newPassword;
      users[key].updatedAt = Date.now();
    }
  }
  writeLocalUsers(users);
  notifyDataChangeListeners(true);

  await tryOptionalApi(`/api/users/${encodeURIComponent(userId)}/reset-password`, {
    method: 'POST',
    body: JSON.stringify({ newPassword }),
  });
}

export async function setAdminRole(uid: string, grant: boolean): Promise<void> {
  const users = readLocalUsers();
  for (const key of Object.keys(users)) {
    if (users[key].uid === uid) {
      users[key].isAdmin = grant;
      users[key].updatedAt = Date.now();
    }
  }
  writeLocalUsers(users);
  notifyDataChangeListeners(true);

  await tryOptionalApi('/api/admin/roles', {
    method: 'POST',
    body: JSON.stringify({ uid, grant }),
  });
}

// --- Support Requests & Messages (LocalStorage First + Optional Server Sync) ---

export async function createSupportRequest(params: {
  userDisplayName: string;
  phoneNumber: string;
  issueTitle: string;
  issueDescription: string;
}): Promise<SupportRequest> {
  const user = currentSession?.sessionUser;
  if (!user) {
    throw new Error('Please sign in first.');
  }

  const now = Date.now();
  const requestId = `req_${now}_${Math.random().toString(36).slice(2, 8)}`;
  const localReq: SupportRequest = {
    requestId,
    userId: user.uid,
    userDisplayName: params.userDisplayName || params.phoneNumber || user.phoneNumber || 'User',
    userPhoneMasked: maskPhoneNumber(params.phoneNumber),
    userPhoneFull: params.phoneNumber,
    issueTitle: params.issueTitle.trim() || 'Screen Sharing Support Request',
    issueDescription: params.issueDescription.trim(),
    deviceType: detectDevicePlatform(),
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

  const requests = readLocalRequests();
  requests[requestId] = localReq;
  writeLocalRequests(requests);
  notifyDataChangeListeners(true);

  const serverRes = await tryOptionalApi<{ request: SupportRequest }>('/api/support-requests', {
    method: 'POST',
    body: JSON.stringify({
      ...params,
      deviceType: detectDevicePlatform(),
    }),
  });
  if (serverRes?.request) {
    const latest = readLocalRequests();
    delete latest[requestId];
    latest[serverRes.request.requestId] = serverRes.request;
    writeLocalRequests(latest);
    notifyDataChangeListeners(true);
    return serverRes.request;
  }

  return localReq;
}

function updateLocalRequest(requestId: string, updater: (req: SupportRequest) => SupportRequest) {
  const requests = readLocalRequests();
  const existing = requests[requestId];
  if (!existing) return;
  requests[requestId] = updater(existing);
  writeLocalRequests(requests);
  notifyDataChangeListeners(true);
}

export async function acceptSupportRequest(requestId: string): Promise<void> {
  const admin = currentSession?.sessionUser;
  updateLocalRequest(requestId, (req) => ({
    ...req,
    status: 'accepted',
    adminId: admin?.uid || 'admin',
    adminName: admin?.phoneNumber || admin?.displayName || 'Support Admin',
    updatedAt: Date.now(),
  }));

  await tryOptionalApi(`/api/support-requests/${encodeURIComponent(requestId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ action: 'accept' }),
  });
}

export async function rejectSupportRequest(requestId: string, reason: string): Promise<void> {
  updateLocalRequest(requestId, (req) => ({
    ...req,
    status: 'rejected',
    rejectionReason: reason,
    screenSharingActive: false,
    voiceActive: false,
    endedAtMs: Date.now(),
    updatedAt: Date.now(),
  }));

  await tryOptionalApi(`/api/support-requests/${encodeURIComponent(requestId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ action: 'reject', reason }),
  });
}

export async function grantConsentAndStartSharing(
  requestId: string,
  voiceActive: boolean,
  startedAtMs: number
): Promise<void> {
  updateLocalRequest(requestId, (req) => ({
    ...req,
    consentGranted: true,
    screenSharingActive: true,
    status: 'sharing_active',
    voiceActive,
    startedAtMs: req.startedAtMs || startedAtMs || Date.now(),
    updatedAt: Date.now(),
  }));

  await tryOptionalApi(`/api/support-requests/${encodeURIComponent(requestId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ action: 'consent_start', voiceActive, startedAtMs }),
  });
}

export async function stopScreenSharingInSession(
  requestId: string,
  durationSeconds: number,
  voiceActive: boolean
): Promise<void> {
  updateLocalRequest(requestId, (req) => ({
    ...req,
    screenSharingActive: false,
    status: req.status === 'sharing_active' ? 'accepted' : req.status,
    durationSeconds,
    voiceActive,
    updatedAt: Date.now(),
  }));

  await tryOptionalApi(`/api/support-requests/${encodeURIComponent(requestId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ action: 'stop_sharing', durationSeconds, voiceActive }),
  });
}

export async function updateSessionVoiceState(
  requestId: string,
  voiceActive: boolean,
  startedAtMs: number
): Promise<void> {
  updateLocalRequest(requestId, (req) => ({
    ...req,
    voiceActive,
    startedAtMs: req.startedAtMs || startedAtMs,
    updatedAt: Date.now(),
  }));

  await tryOptionalApi(`/api/support-requests/${encodeURIComponent(requestId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ action: 'voice_state', voiceActive, startedAtMs }),
  });
}

export async function endSupportSession(
  requestId: string,
  durationSeconds: number,
  targetStatus: 'completed' | 'cancelled' = 'completed'
): Promise<void> {
  updateLocalRequest(requestId, (req) => ({
    ...req,
    status: targetStatus,
    screenSharingActive: false,
    voiceActive: false,
    durationSeconds,
    endedAtMs: Date.now(),
    updatedAt: Date.now(),
  }));

  await tryOptionalApi(`/api/support-requests/${encodeURIComponent(requestId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ action: 'end', durationSeconds, targetStatus }),
  });
}

export async function sendSupportMessage(params: {
  requestId: string;
  senderRole: 'user' | 'admin';
  text: string;
}): Promise<SupportMessage> {
  const user = currentSession?.sessionUser;
  const now = Date.now();
  const localMsg: SupportMessage = {
    messageId: `msg_${now}_${Math.random().toString(36).slice(2, 8)}`,
    requestId: params.requestId,
    senderId: user?.uid || 'local',
    senderName: user?.phoneNumber || user?.displayName || (params.senderRole === 'admin' ? 'Admin' : 'User'),
    senderRole: params.senderRole,
    text: params.text,
    createdAt: now,
  };

  const allMsgs = readLocalMessages();
  const existing = allMsgs[params.requestId] || [];
  allMsgs[params.requestId] = [...existing, localMsg];
  writeLocalMessages(allMsgs);
  notifyDataChangeListeners(true);

  const serverRes = await tryOptionalApi<{ message: SupportMessage }>(
    `/api/support-requests/${encodeURIComponent(params.requestId)}/messages`,
    {
      method: 'POST',
      body: JSON.stringify({
        senderRole: params.senderRole,
        text: params.text,
      }),
    }
  );
  return serverRes?.message || localMsg;
}

// --- Real-Time Subscriptions (LocalStorage + BroadcastChannel + Optional Server Sync) ---

export function subscribeToCurrentProfile(
  onUpdate: (profile: UserProfile | null, privateInfo: UserPrivateInfo | null) => void
): () => void {
  let active = true;

  const pushLocal = () => {
    if (!active || !currentSession) return;
    const users = readLocalUsers();
    const norm = normalizePhoneDigits(currentSession.sessionUser.phoneNumber);
    const rec = users[norm];
    if (rec) {
      const payload = buildPayloadFromLocalRecord(rec);
      onUpdate(payload.profile, payload.privateInfo);
    } else {
      onUpdate(currentSession.profile, currentSession.privateInfo);
    }
  };

  const refreshServer = async () => {
    const data = await tryOptionalApi<AuthSessionPayload>('/api/auth/me');
    if (!active || !data) return;
    if (data.token) {
      memoryBearerToken = data.token;
    }
    onUpdate(data.profile, data.privateInfo);
  };

  pushLocal();
  void refreshServer();

  const onLocalChange = () => pushLocal();
  dataChangeListeners.add(onLocalChange);

  const unsubWs = signalingService.onEvent((evt) => {
    if (evt.type === 'data:users_updated') {
      void refreshServer();
    }
  });

  const timer = window.setInterval(() => {
    void refreshServer();
  }, 15000);

  return () => {
    active = false;
    dataChangeListeners.delete(onLocalChange);
    unsubWs();
    window.clearInterval(timer);
  };
}

export function subscribeToSupportRequests(
  onUpdate: (requests: SupportRequest[]) => void
): () => void {
  let active = true;

  const getFilteredLocalRequests = (): SupportRequest[] => {
    const all = Object.values(readLocalRequests());
    const user = currentSession?.sessionUser;
    const filtered = user?.isAdmin
      ? all
      : all.filter((r) => !user || r.userId === user.uid || r.userPhoneFull === user.phoneNumber);
    return filtered.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  };

  const pushLocal = () => {
    if (active) {
      onUpdate(getFilteredLocalRequests());
    }
  };

  const refreshServer = async () => {
    const data = await tryOptionalApi<{ requests: SupportRequest[] }>('/api/support-requests');
    if (active && data?.requests) {
      const map = readLocalRequests();
      for (const req of data.requests) {
        map[req.requestId] = req;
      }
      writeLocalRequests(map);
      onUpdate(getFilteredLocalRequests());
    }
  };

  pushLocal();
  void refreshServer();

  const onLocalChange = () => pushLocal();
  dataChangeListeners.add(onLocalChange);

  const unsubWs = signalingService.onEvent((evt) => {
    if (
      evt.type === 'data:requests_updated' ||
      evt.type === 'session:accepted' ||
      evt.type === 'session:rejected' ||
      evt.type === 'session:consent_granted' ||
      evt.type === 'session:screen_started' ||
      evt.type === 'session:screen_stopped' ||
      evt.type === 'session:ended'
    ) {
      pushLocal();
      void refreshServer();
    }
  });

  const timer = window.setInterval(() => {
    void refreshServer();
  }, 8000);

  return () => {
    active = false;
    dataChangeListeners.delete(onLocalChange);
    unsubWs();
    window.clearInterval(timer);
  };
}

export function subscribeToAdminUsersDirectory(
  onUpdate: (data: {
    users: UserProfile[];
    privateInfos: Record<string, UserPrivateInfo>;
    admins: AdminUser[];
  }) => void
): () => void {
  let active = true;

  const buildLocalDirectory = () => {
    const localUsers = Object.values(readLocalUsers());
    const users: UserProfile[] = [];
    const privateInfos: Record<string, UserPrivateInfo> = {};
    const admins: AdminUser[] = [];

    for (const rec of localUsers) {
      const payload = buildPayloadFromLocalRecord(rec);
      users.push(payload.profile);
      privateInfos[rec.uid] = payload.privateInfo;
      if (rec.isAdmin) {
        admins.push({
          uid: rec.uid,
          email: '',
          phoneNumber: rec.phoneNumber,
          displayName: rec.phoneNumber,
          createdAt: rec.createdAt,
        });
      }
    }
    return { users, privateInfos, admins };
  };

  const pushLocal = () => {
    if (active) {
      onUpdate(buildLocalDirectory());
    }
  };

  const refreshServer = async () => {
    const data = await tryOptionalApi<{
      users: UserProfile[];
      privateInfos: Record<string, UserPrivateInfo>;
      admins: AdminUser[];
    }>('/api/users');
    if (active && data) {
      onUpdate({
        users: data.users || [],
        privateInfos: data.privateInfos || {},
        admins: data.admins || [],
      });
    }
  };

  pushLocal();
  void refreshServer();

  const onLocalChange = () => pushLocal();
  dataChangeListeners.add(onLocalChange);

  const unsubWs = signalingService.onEvent((evt) => {
    if (evt.type === 'data:users_updated') {
      pushLocal();
      void refreshServer();
    }
  });

  const timer = window.setInterval(() => {
    void refreshServer();
  }, 10000);

  return () => {
    active = false;
    dataChangeListeners.delete(onLocalChange);
    unsubWs();
    window.clearInterval(timer);
  };
}

export function subscribeToSessionMessages(
  requestId: string,
  onUpdate: (messages: SupportMessage[]) => void
): () => void {
  let active = true;

  const pushLocal = () => {
    if (!active) return;
    const allMsgs = readLocalMessages();
    onUpdate(allMsgs[requestId] || []);
  };

  const refreshServer = async () => {
    const data = await tryOptionalApi<{ messages: SupportMessage[] }>(
      `/api/support-requests/${encodeURIComponent(requestId)}/messages`
    );
    if (active && data?.messages) {
      const allMsgs = readLocalMessages();
      allMsgs[requestId] = data.messages;
      writeLocalMessages(allMsgs);
      onUpdate(data.messages);
    }
  };

  pushLocal();
  void refreshServer();

  const onLocalChange = () => pushLocal();
  dataChangeListeners.add(onLocalChange);

  const unsubWs = signalingService.onEvent((evt) => {
    if (
      (evt.type === 'data:messages_updated' || evt.type === 'chat:message') &&
      evt.requestId === requestId
    ) {
      pushLocal();
      void refreshServer();
    }
  });

  const timer = window.setInterval(() => {
    void refreshServer();
  }, 6000);

  return () => {
    active = false;
    dataChangeListeners.delete(onLocalChange);
    unsubWs();
    window.clearInterval(timer);
  };
}
