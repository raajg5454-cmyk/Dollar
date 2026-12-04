import {
  AdminUser,
  AppSessionUser,
  detectDevicePlatform,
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

interface LocalUserRecord {
  uid: string;
  phoneNumber: string;
  phoneNormalized: string;
  password: string;
  displayName: string;
  isAdmin: boolean;
  token?: string;
  createdAt: number;
  updatedAt: number;
}

// Keep Bearer session token in memory when synced with signaling backend
let memoryBearerToken: string | null = null;

export interface AuthSessionPayload {
  token?: string;
  sessionUser: AppSessionUser;
  profile: UserProfile;
  privateInfo: UserPrivateInfo;
}

type SessionListener = (payload: AuthSessionPayload | null) => void;
const sessionListeners = new Set<SessionListener>();
let currentSession: AuthSessionPayload | null = null;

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

function readLocalUsers(): Record<string, LocalUserRecord> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(LOCAL_USERS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, LocalUserRecord>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalUsers(users: Record<string, LocalUserRecord>) {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(LOCAL_USERS_STORAGE_KEY, JSON.stringify(users));
  } catch {
    // ignore storage quota failures
  }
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
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(LOCAL_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthSessionPayload;
    if (parsed && parsed.sessionUser && parsed.sessionUser.uid) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function buildPayloadFromLocalRecord(record: LocalUserRecord): AuthSessionPayload {
  const platform = detectDevicePlatform();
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
      isOnline: true,
      isBlocked: false,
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

async function tryOptionalBackendAuth(
  endpoint: '/api/auth/register' | '/api/auth/login',
  body: Record<string, unknown>
): Promise<AuthSessionPayload | null> {
  try {
    const res = await fetch(apiUrl(endpoint), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      redirect: 'manual',
      body: JSON.stringify(body),
    });
    if (res.type === 'opaqueredirect' || res.status === 0 || !res.ok) {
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

async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const token = await getActiveAuthToken();
  const headers = new Headers(init.headers || {});
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const resolvedUrl = url.startsWith('http') ? url : apiUrl(url);
  const res = await fetch(resolvedUrl, {
    ...init,
    headers,
    credentials: 'include',
    redirect: 'manual',
  });

  if (res.type === 'opaqueredirect' || res.status === 0) {
    throw new Error('Request unavailable in current preview session.');
  }

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const errMsg = typeof data.error === 'string' ? data.error : `Request failed (${res.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}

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

  const record: LocalUserRecord = existing
    ? {
        ...existing,
        phoneNumber: cleanPhone,
        password: params.password,
        updatedAt: now,
      }
    : {
        uid: `usr_${phoneNormalized}_${now}`,
        phoneNumber: cleanPhone,
        phoneNormalized,
        password: params.password,
        displayName: cleanPhone,
        isAdmin: false,
        createdAt: now,
        updatedAt: now,
      };

  users[phoneNormalized] = record;
  writeLocalUsers(users);

  const localPayload = buildPayloadFromLocalRecord(record);
  memoryBearerToken = localPayload.token || null;
  writeLocalSession(localPayload);
  notifySessionListeners(localPayload);

  // Silently attempt backend registration in background if server is available (never throws)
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
    localMatch.updatedAt = Date.now();
    users[phoneNormalized] = localMatch;
    writeLocalUsers(users);

    const localPayload = buildPayloadFromLocalRecord(localMatch);
    memoryBearerToken = localPayload.token || null;
    writeLocalSession(localPayload);
    notifySessionListeners(localPayload);

    // Optional silent backend sync if server is online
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

  // If account wasn't in localStorage yet (e.g., server-bootstrapped admin), check optional server silently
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
      token: serverPayload.token,
      createdAt: now,
      updatedAt: now,
    };
    writeLocalUsers(users);
    memoryBearerToken = serverPayload.token || null;
    writeLocalSession(serverPayload);
    notifySessionListeners(serverPayload);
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

  try {
    const res = await fetch(apiUrl('/api/auth/me'), {
      method: 'GET',
      credentials: 'include',
      redirect: 'manual',
    });
    if (res.type === 'opaqueredirect' || res.status === 0 || !res.ok) return null;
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

// --- Profile & User Management ---

export async function updateUserPresence(isOnline: boolean): Promise<void> {
  try {
    await apiFetch('/api/users/me', {
      method: 'PATCH',
      body: JSON.stringify({ isOnline }),
    });
  } catch {
    // ignore background presence errors
  }
}

export async function updateUserAccountDetails(
  phoneNumber: string
): Promise<{ profile: UserProfile; privateInfo: UserPrivateInfo }> {
  const cleanPhone = phoneNumber.trim();
  const normalized = normalizePhoneDigits(cleanPhone);

  if (currentSession) {
    const users = readLocalUsers();
    const oldNorm = normalizePhoneDigits(currentSession.sessionUser.phoneNumber);
    const existing = users[oldNorm];
    if (existing) {
      delete users[oldNorm];
      users[normalized || oldNorm] = {
        ...existing,
        phoneNumber: cleanPhone,
        phoneNormalized: normalized || oldNorm,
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

    try {
      const res = await apiFetch<{ profile: UserProfile; privateInfo: UserPrivateInfo }>(
        '/api/users/me',
        {
          method: 'PATCH',
          body: JSON.stringify({ displayName: cleanPhone, phoneNumber: cleanPhone, email: '' }),
        }
      );
      return res;
    } catch {
      return { profile: updatedPayload.profile, privateInfo: updatedPayload.privateInfo };
    }
  }

  throw new Error('No active session.');
}

export async function setUserBlockedStatus(userId: string, isBlocked: boolean): Promise<void> {
  await apiFetch(`/api/users/${encodeURIComponent(userId)}/block`, {
    method: 'PATCH',
    body: JSON.stringify({ isBlocked }),
  });
}

export async function resetUserPasswordAdmin(
  userId: string,
  newPassword: string
): Promise<void> {
  await apiFetch(`/api/users/${encodeURIComponent(userId)}/reset-password`, {
    method: 'POST',
    body: JSON.stringify({ newPassword }),
  });
}

export async function setAdminRole(uid: string, grant: boolean): Promise<void> {
  await apiFetch('/api/admin/roles', {
    method: 'POST',
    body: JSON.stringify({ uid, grant }),
  });
}

// --- Support Requests & Messages ---

export async function createSupportRequest(params: {
  userDisplayName: string;
  phoneNumber: string;
  issueTitle: string;
  issueDescription: string;
}): Promise<SupportRequest> {
  const res = await apiFetch<{ request: SupportRequest }>('/api/support-requests', {
    method: 'POST',
    body: JSON.stringify({
      ...params,
      deviceType: detectDevicePlatform(),
    }),
  });
  return res.request;
}

export async function acceptSupportRequest(requestId: string): Promise<void> {
  await apiFetch(`/api/support-requests/${encodeURIComponent(requestId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ action: 'accept' }),
  });
}

export async function rejectSupportRequest(requestId: string, reason: string): Promise<void> {
  await apiFetch(`/api/support-requests/${encodeURIComponent(requestId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ action: 'reject', reason }),
  });
}

export async function grantConsentAndStartSharing(
  requestId: string,
  voiceActive: boolean,
  startedAtMs: number
): Promise<void> {
  await apiFetch(`/api/support-requests/${encodeURIComponent(requestId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ action: 'consent_start', voiceActive, startedAtMs }),
  });
}

export async function stopScreenSharingInSession(
  requestId: string,
  durationSeconds: number,
  voiceActive: boolean
): Promise<void> {
  await apiFetch(`/api/support-requests/${encodeURIComponent(requestId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ action: 'stop_sharing', durationSeconds, voiceActive }),
  });
}

export async function updateSessionVoiceState(
  requestId: string,
  voiceActive: boolean,
  startedAtMs: number
): Promise<void> {
  await apiFetch(`/api/support-requests/${encodeURIComponent(requestId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ action: 'voice_state', voiceActive, startedAtMs }),
  });
}

export async function endSupportSession(
  requestId: string,
  durationSeconds: number,
  targetStatus: 'completed' | 'cancelled' = 'completed'
): Promise<void> {
  await apiFetch(`/api/support-requests/${encodeURIComponent(requestId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ action: 'end', durationSeconds, targetStatus }),
  });
}

export async function sendSupportMessage(params: {
  requestId: string;
  senderRole: 'user' | 'admin';
  text: string;
}): Promise<SupportMessage> {
  const res = await apiFetch<{ message: SupportMessage }>(
    `/api/support-requests/${encodeURIComponent(params.requestId)}/messages`,
    {
      method: 'POST',
      body: JSON.stringify({
        senderRole: params.senderRole,
        text: params.text,
      }),
    }
  );
  return res.message;
}

// --- Real-Time Subscriptions (WebSocket Event Push + Polling Fallback) ---

export function subscribeToCurrentProfile(
  onUpdate: (profile: UserProfile | null, privateInfo: UserPrivateInfo | null) => void
): () => void {
  let active = true;

  const refresh = async () => {
    try {
      const data = await apiFetch<AuthSessionPayload>('/api/auth/me');
      if (!active) return;
      if (data.token) {
        memoryBearerToken = data.token;
      }
      onUpdate(data.profile, data.privateInfo);
    } catch {
      // ignore transient or offline errors
    }
  };

  void refresh();

  const unsubWs = signalingService.onEvent((evt) => {
    if (evt.type === 'data:users_updated') {
      void refresh();
    }
  });

  const timer = window.setInterval(() => {
    void refresh();
  }, 15000);

  return () => {
    active = false;
    unsubWs();
    window.clearInterval(timer);
  };
}

export function subscribeToSupportRequests(
  onUpdate: (requests: SupportRequest[]) => void
): () => void {
  let active = true;

  const refresh = async () => {
    try {
      const data = await apiFetch<{ requests: SupportRequest[] }>('/api/support-requests');
      if (active) onUpdate(data.requests || []);
    } catch {
      // ignore transient or offline errors
    }
  };

  void refresh();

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
      void refresh();
    }
  });

  const timer = window.setInterval(() => {
    void refresh();
  }, 8000);

  return () => {
    active = false;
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

  const refresh = async () => {
    try {
      const data = await apiFetch<{
        users: UserProfile[];
        privateInfos: Record<string, UserPrivateInfo>;
        admins: AdminUser[];
      }>('/api/users');
      if (active) {
        onUpdate({
          users: data.users || [],
          privateInfos: data.privateInfos || {},
          admins: data.admins || [],
        });
      }
    } catch {
      // ignore transient errors
    }
  };

  void refresh();

  const unsubWs = signalingService.onEvent((evt) => {
    if (evt.type === 'data:users_updated') {
      void refresh();
    }
  });

  const timer = window.setInterval(() => {
    void refresh();
  }, 10000);

  return () => {
    active = false;
    unsubWs();
    window.clearInterval(timer);
  };
}

export function subscribeToSessionMessages(
  requestId: string,
  onUpdate: (messages: SupportMessage[]) => void
): () => void {
  let active = true;

  const refresh = async () => {
    try {
      const data = await apiFetch<{ messages: SupportMessage[] }>(
        `/api/support-requests/${encodeURIComponent(requestId)}/messages`
      );
      if (active) onUpdate(data.messages || []);
    } catch {
      // ignore transient errors
    }
  };

  void refresh();

  const unsubWs = signalingService.onEvent((evt) => {
    if (
      (evt.type === 'data:messages_updated' || evt.type === 'chat:message') &&
      evt.requestId === requestId
    ) {
      void refresh();
    }
  });

  const timer = window.setInterval(() => {
    void refresh();
  }, 6000);

  return () => {
    active = false;
    unsubWs();
    window.clearInterval(timer);
  };
}
