import { signOut, User } from 'firebase/auth';
import { auth } from '../firebase';
import {
  AdminUser,
  AppSessionUser,
  detectDevicePlatform,
  SupportMessage,
  SupportRequest,
  UserPrivateInfo,
  UserProfile,
} from '../types';
import { apiUrl, isLocalAppShell } from '../utils/apiBase';
import { signalingService } from './signalingService';

// Keep Bearer session token strictly in memory (never localStorage or sessionStorage)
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
  if (auth.currentUser) {
    try {
      return await auth.currentUser.getIdToken();
    } catch {
      return null;
    }
  }
  return null;
}

export class PreviewSessionError extends Error {
  readonly isIframeRedirect: boolean;
  constructor(message: string, isIframeRedirect = false) {
    super(message);
    this.name = 'PreviewSessionError';
    this.isIframeRedirect = isIframeRedirect;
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
  let res: Response | null = null;
  let lastNetworkErr: unknown = null;
  const retryDelays = [700, 1500, 2500];

  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      res = await fetch(resolvedUrl, {
        ...init,
        headers,
        credentials: 'include',
        redirect: 'manual',
      });
      if (res.type === 'opaqueredirect' || res.status === 0) {
        throw new PreviewSessionError(
          'Mobile Preview iframe me browser cookies/session block ho rahe hain. Neeche "Open App in New Tab" button par tap karke app ko seedhe browser tab me kholein.',
          true
        );
      }
      break;
    } catch (err) {
      if (err instanceof PreviewSessionError) {
        throw err;
      }
      lastNetworkErr = err;
      if (attempt < retryDelays.length) {
        await new Promise((r) => window.setTimeout(r, retryDelays[attempt]));
      }
    }
  }

  if (!res) {
    console.warn('API fetch network failure:', resolvedUrl, lastNetworkErr);
    throw new PreviewSessionError(
      isLocalAppShell()
        ? 'Server se connect nahi ho paya. Internet check karein ya AI Studio me app ko Deploy/Share karke dubara try karein.'
        : 'Server se connection abhi nahi ho paya. Kripya "Open App in New Tab" button par tap karke app ko seedhe browser me kholein.',
      false
    );
  }

  const contentType = res.headers.get('content-type') || '';
  const rawText = await res.text();
  let data: Record<string, unknown> = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      if (res.ok && contentType.includes('text/html')) {
        throw new PreviewSessionError(
          'Browser preview session verify kar raha hai. Kripya "Open App in New Tab" par tap karke app ko direct browser tab me kholein.',
          true
        );
      }
    }
  }

  if (!res.ok) {
    if (res.status === 404) {
      throw new Error(
        isLocalAppShell()
          ? 'Server abhi live nahi mila (404). AI Studio me upar "Share / Deploy" button dabakar app ko publish karein, phir Push changes to GitHub se naya APK banayein.'
          : 'Backend API abhi live nahi mila (404). AI Studio me app ko Deploy/Publish karein ya Dev preview URL par chalayein.'
      );
    }
    const errMsg = typeof data.error === 'string' ? data.error : `Request failed (${res.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}

export async function fetchBootstrapStatus(): Promise<{ hasAdmin: boolean }> {
  return apiFetch<{ hasAdmin: boolean }>('/api/auth/bootstrap-status');
}

export async function registerWithMobile(params: {
  displayName?: string;
  phoneNumber: string;
  email?: string;
  password: string;
  confirmPassword: string;
}): Promise<AuthSessionPayload> {
  const res = await apiFetch<AuthSessionPayload>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      ...params,
      devicePlatform: detectDevicePlatform(),
    }),
  });
  if (res.token) {
    memoryBearerToken = res.token;
  }
  notifySessionListeners(res);
  return res;
}

export async function setupFirstAdminWithMobile(params: {
  displayName?: string;
  phoneNumber: string;
  email?: string;
  password: string;
  confirmPassword: string;
}): Promise<AuthSessionPayload> {
  const res = await apiFetch<AuthSessionPayload>('/api/auth/setup-first-admin', {
    method: 'POST',
    body: JSON.stringify({
      ...params,
      devicePlatform: detectDevicePlatform(),
    }),
  });
  if (res.token) {
    memoryBearerToken = res.token;
  }
  notifySessionListeners(res);
  return res;
}

export async function loginWithMobile(params: {
  phoneNumber: string;
  password: string;
}): Promise<AuthSessionPayload> {
  const res = await apiFetch<AuthSessionPayload>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      ...params,
      devicePlatform: detectDevicePlatform(),
    }),
  });
  if (res.token) {
    memoryBearerToken = res.token;
  }
  notifySessionListeners(res);
  return res;
}

export async function syncFirebaseUserToBackend(
  firebaseUser: User
): Promise<AuthSessionPayload> {
  const idToken = await firebaseUser.getIdToken();
  const payloadBody = JSON.stringify({
    devicePlatform: detectDevicePlatform(),
  });

  let res: Response | null = null;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      res = await fetch(apiUrl('/api/auth/firebase-sync'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        credentials: 'include',
        redirect: 'manual',
        body: payloadBody,
      });
      if (res.type === 'opaqueredirect' || res.status === 0) {
        throw new PreviewSessionError(
          'Preview iframe session redirect hua. Kripya "Open App in New Tab" par tap karke direct tab me login karein.',
          true
        );
      }
      break;
    } catch (err) {
      if (err instanceof PreviewSessionError) {
        throw err;
      }
      lastErr = err;
      if (attempt < 2) {
        await new Promise((r) => window.setTimeout(r, 900));
      }
    }
  }

  if (!res) {
    throw lastErr instanceof Error
      ? lastErr
      : new Error('Unable to reach server to sync Google session.');
  }

  const data = (await res.json().catch(() => ({}))) as AuthSessionPayload & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || 'Failed to verify Google account with server.');
  }
  memoryBearerToken = null;
  const payload: AuthSessionPayload = {
    token: idToken,
    sessionUser: data.sessionUser,
    profile: data.profile,
    privateInfo: data.privateInfo,
  };
  notifySessionListeners(payload);
  return payload;
}

export async function restoreServerSession(): Promise<AuthSessionPayload | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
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
      notifySessionListeners(data);
      return data;
    } catch {
      if (attempt === 0) {
        await new Promise((r) => window.setTimeout(r, 700));
      }
    }
  }
  return null;
}

export async function logoutUnified(): Promise<void> {
  try {
    await apiFetch('/api/auth/logout', { method: 'POST' });
  } catch {
    // ignore network failures during logout
  }
  memoryBearerToken = null;
  if (auth.currentUser) {
    try {
      await signOut(auth);
    } catch {
      // ignore
    }
  }
  notifySessionListeners(null);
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
  displayName: string,
  phoneNumber: string,
  email: string
): Promise<{ profile: UserProfile; privateInfo: UserPrivateInfo }> {
  const res = await apiFetch<{ profile: UserProfile; privateInfo: UserPrivateInfo }>(
    '/api/users/me',
    {
      method: 'PATCH',
      body: JSON.stringify({ displayName, phoneNumber, email }),
    }
  );
  if (currentSession) {
    notifySessionListeners({
      ...currentSession,
      sessionUser: {
        ...currentSession.sessionUser,
        displayName: res.profile.displayName,
        phoneNumber: res.privateInfo.phoneNumber,
        email: res.privateInfo.email,
      },
      profile: res.profile,
      privateInfo: res.privateInfo,
    });
  }
  return res;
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
      if (data.token && !auth.currentUser) {
        memoryBearerToken = data.token;
      }
      onUpdate(data.profile, data.privateInfo);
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
      // ignore transient errors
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
