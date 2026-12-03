import { Timestamp } from 'firebase/firestore';

export type DevicePlatform = 'android_apk' | 'android_web' | 'desktop_web' | 'ios_web';

export type SupportStatus =
  | 'pending'
  | 'accepted'
  | 'rejected'
  | 'sharing_active'
  | 'completed'
  | 'cancelled';

export interface UserProfile {
  uid: string;
  displayName: string;
  devicePlatform: DevicePlatform;
  isOnline: boolean;
  isBlocked: boolean;
  lastSeenAt: Timestamp | null;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface UserPrivateInfo {
  uid: string;
  phoneNumber: string;
  email: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface AdminUser {
  uid: string;
  email: string;
  displayName: string;
  createdAt: Timestamp | null;
}

export interface SupportRequest {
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
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface SupportMessage {
  messageId: string;
  requestId: string;
  senderId: string;
  senderName: string;
  senderRole: 'user' | 'admin';
  text: string;
  createdAt: Timestamp | null;
}

export interface AndroidScreenShareBridge {
  isNativeAndroidApp?: () => boolean;
  requestScreenCapture: (requestId: string, wsUrl: string, firebaseIdToken: string) => void;
  stopScreenCapture: (requestId: string) => void;
  setVoiceMuted?: (muted: boolean) => void;
}

declare global {
  interface Window {
    AndroidScreenShare?: AndroidScreenShareBridge;
    onAndroidScreenShareResult?: (payload: {
      requestId: string;
      granted: boolean;
      error?: string;
    }) => void;
  }
}

export function clampString(val: string, maxLen: number): string {
  return val.trim().slice(0, maxLen);
}

export function generateSafeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

export function maskPhoneNumber(phone: string): string {
  const cleaned = phone.replace(/\s+/g, '');
  if (!cleaned) return '';
  if (cleaned.length <= 4) return cleaned;
  return `${'*'.repeat(Math.max(2, cleaned.length - 4))}${cleaned.slice(-4)}`;
}

export function normalizePhoneToAuthEmail(phone: string): string {
  const digits = phone.replace(/[^\d+]/g, '');
  const safeDigits = digits.replace(/\+/g, '');
  return `u_${safeDigits}@phone.remotehelp.app`;
}

export function detectDevicePlatform(): DevicePlatform {
  if (typeof window !== 'undefined' && window.AndroidScreenShare) {
    return 'android_apk';
  }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
  if (/android/.test(ua)) return 'android_web';
  if (/iphone|ipad|ipod/.test(ua)) return 'ios_web';
  return 'desktop_web';
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function formatTimestamp(ts: Timestamp | null | undefined): string {
  if (!ts) return 'Just now';
  try {
    return ts.toDate().toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return 'Just now';
  }
}
