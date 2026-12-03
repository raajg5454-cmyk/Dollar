import { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  limit,
  Unsubscribe,
} from 'firebase/firestore';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  handleFirestoreError,
  OperationType,
} from '../firebase';
import {
  AdminUser,
  clampString,
  detectDevicePlatform,
  generateSafeId,
  maskPhoneNumber,
  SupportMessage,
  SupportRequest,
  UserPrivateInfo,
  UserProfile,
} from '../types';

export async function checkIsAdmin(user: User | null): Promise<boolean> {
  if (!user) return false;
  if (
    user.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL &&
    user.emailVerified
  ) {
    return true;
  }
  const path = `admins/${user.uid}`;
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    return snap.exists();
  } catch {
    return false;
  }
}

export function subscribeToAdminsList(
  onUpdate: (admins: AdminUser[]) => void
): Unsubscribe {
  const path = 'admins';
  const q = query(collection(db, 'admins'), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      onUpdate(snap.docs.map((d) => d.data() as AdminUser));
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path)
  );
}

export async function grantAdminAccess(
  target: UserProfile,
  contactIdentifier: string
): Promise<void> {
  const path = `admins/${target.uid}`;
  const safeEmail =
    clampString(contactIdentifier || `${target.uid}@admin.remotehelp.app`, 160) ||
    `${target.uid}@admin.remotehelp.app`;
  const safeName = clampString(target.displayName, 80) || 'Support Admin';
  try {
    await setDoc(doc(db, 'admins', target.uid), {
      uid: target.uid,
      email: safeEmail.length >= 3 ? safeEmail : `${target.uid}@admin.remotehelp.app`,
      displayName: safeName,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function revokeAdminAccess(targetUid: string): Promise<void> {
  const path = `admins/${targetUid}`;
  try {
    await deleteDoc(doc(db, 'admins', targetUid));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

const profileEnsureQueue = new Map<string, Promise<UserProfile>>();

export function ensureUserProfile(
  user: User,
  extra?: { displayName?: string; phoneNumber?: string; email?: string }
): Promise<UserProfile> {
  const previous = profileEnsureQueue.get(user.uid) ?? Promise.resolve(null as unknown as UserProfile);
  const next = previous
    .catch(() => undefined)
    .then(() => runEnsureUserProfile(user, extra));

  profileEnsureQueue.set(user.uid, next);
  next.finally(() => {
    if (profileEnsureQueue.get(user.uid) === next) {
      profileEnsureQueue.delete(user.uid);
    }
  });
  return next;
}

async function runEnsureUserProfile(
  user: User,
  extra?: { displayName?: string; phoneNumber?: string; email?: string }
): Promise<UserProfile> {
  const userRef = doc(db, 'users', user.uid);
  const privateRef = doc(db, 'users', user.uid, 'private', 'info');
  const platform = detectDevicePlatform();

  let existingProfile: UserProfile | null = null;
  try {
    const snap = await getDoc(userRef);
    if (snap.exists()) {
      existingProfile = snap.data() as UserProfile;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${user.uid}`);
  }

  const chosenName = clampString(
    extra?.displayName ||
      existingProfile?.displayName ||
      user.displayName ||
      extra?.phoneNumber ||
      user.email?.split('@')[0] ||
      'Support User',
    80
  ) || 'Support User';

  if (!existingProfile) {
    const newProfile = {
      uid: user.uid,
      displayName: chosenName,
      devicePlatform: platform,
      isOnline: true,
      isBlocked: false,
      lastSeenAt: serverTimestamp(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(userRef, newProfile);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `users/${user.uid}`);
    }
  } else {
    try {
      await updateDoc(userRef, {
        displayName: chosenName,
        devicePlatform: platform,
        isOnline: true,
        lastSeenAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}`);
    }
  }

  // Ensure PII private document
  let existingPrivate: UserPrivateInfo | null = null;
  try {
    const privSnap = await getDoc(privateRef);
    if (privSnap.exists()) {
      existingPrivate = privSnap.data() as UserPrivateInfo;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${user.uid}/private/info`);
  }

  const phoneVal = clampString(
    extra?.phoneNumber ?? existingPrivate?.phoneNumber ?? user.phoneNumber ?? '',
    24
  );
  const emailVal = clampString(
    extra?.email ?? existingPrivate?.email ?? (user.email?.endsWith('@phone.remotehelp.app') ? '' : user.email || ''),
    160
  );

  if (!existingPrivate) {
    try {
      await setDoc(privateRef, {
        uid: user.uid,
        phoneNumber: phoneVal,
        email: emailVal,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `users/${user.uid}/private/info`);
    }
  } else if (extra?.phoneNumber !== undefined || extra?.email !== undefined) {
    try {
      await updateDoc(privateRef, {
        phoneNumber: phoneVal,
        email: emailVal,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}/private/info`);
    }
  }

  const refreshed = await getDoc(userRef);
  return refreshed.data() as UserProfile;
}

export async function updateUserPresence(uid: string, isOnline: boolean): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      isOnline,
      lastSeenAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateUserAccountDetails(
  uid: string,
  displayName: string,
  phoneNumber: string,
  email: string
): Promise<void> {
  const safeName = clampString(displayName, 80) || 'Support User';
  const safePhone = clampString(phoneNumber, 24);
  const safeEmail = clampString(email, 160);

  try {
    await updateDoc(doc(db, 'users', uid), {
      displayName: safeName,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
  }

  try {
    await updateDoc(doc(db, 'users', uid, 'private', 'info'), {
      phoneNumber: safePhone,
      email: safeEmail,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/private/info`);
  }
}

export async function getUserPrivateInfo(uid: string): Promise<UserPrivateInfo | null> {
  const path = `users/${uid}/private/info`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'private', 'info'));
    return snap.exists() ? (snap.data() as UserPrivateInfo) : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function setUserBlockedStatus(userId: string, isBlocked: boolean): Promise<void> {
  const path = `users/${userId}`;
  try {
    await updateDoc(doc(db, 'users', userId), {
      isBlocked,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function createSupportRequest(params: {
  userId: string;
  userDisplayName: string;
  phoneNumber: string;
  issueTitle: string;
  issueDescription: string;
}): Promise<SupportRequest> {
  const requestId = generateSafeId('req');
  const path = `supportRequests/${requestId}`;
  const payload = {
    requestId,
    userId: params.userId,
    userDisplayName: clampString(params.userDisplayName, 80) || 'Support User',
    userPhoneMasked: maskPhoneNumber(clampString(params.phoneNumber, 24)),
    issueTitle: clampString(params.issueTitle, 120) || 'Technical Assistance Needed',
    issueDescription: clampString(params.issueDescription, 1000),
    deviceType: detectDevicePlatform(),
    status: 'pending' as const,
    adminId: '',
    adminName: '',
    consentGranted: false,
    screenSharingActive: false,
    voiceActive: false,
    rejectionReason: '',
    durationSeconds: 0,
    startedAtMs: 0,
    endedAtMs: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'supportRequests', requestId), payload);
    const snap = await getDoc(doc(db, 'supportRequests', requestId));
    return snap.data() as SupportRequest;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function acceptSupportRequest(
  requestId: string,
  adminId: string,
  adminName: string
): Promise<void> {
  const path = `supportRequests/${requestId}`;
  try {
    await updateDoc(doc(db, 'supportRequests', requestId), {
      status: 'accepted',
      adminId,
      adminName: clampString(adminName, 80) || 'Support Admin',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function rejectSupportRequest(
  requestId: string,
  adminId: string,
  adminName: string,
  reason: string
): Promise<void> {
  const path = `supportRequests/${requestId}`;
  try {
    await updateDoc(doc(db, 'supportRequests', requestId), {
      status: 'rejected',
      adminId,
      adminName: clampString(adminName, 80) || 'Support Admin',
      rejectionReason: clampString(reason || 'Declined by support administrator', 300),
      endedAtMs: Date.now(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function grantConsentAndStartSharing(
  requestId: string,
  voiceActive: boolean,
  startedAtMs: number
): Promise<void> {
  const path = `supportRequests/${requestId}`;
  try {
    await updateDoc(doc(db, 'supportRequests', requestId), {
      status: 'sharing_active',
      consentGranted: true,
      screenSharingActive: true,
      voiceActive,
      startedAtMs: Math.max(0, Math.floor(startedAtMs)),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function stopScreenSharingInSession(
  requestId: string,
  durationSeconds: number,
  voiceActive: boolean
): Promise<void> {
  const path = `supportRequests/${requestId}`;
  try {
    await updateDoc(doc(db, 'supportRequests', requestId), {
      status: 'accepted',
      screenSharingActive: false,
      voiceActive,
      durationSeconds: Math.max(0, Math.min(86400, Math.floor(durationSeconds))),
      endedAtMs: Date.now(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateSessionVoiceState(
  requestId: string,
  voiceActive: boolean,
  consentGranted: boolean,
  screenSharingActive: boolean,
  status: 'accepted' | 'sharing_active',
  startedAtMs: number
): Promise<void> {
  const path = `supportRequests/${requestId}`;
  try {
    await updateDoc(doc(db, 'supportRequests', requestId), {
      status,
      consentGranted,
      screenSharingActive,
      voiceActive,
      startedAtMs: Math.max(0, Math.floor(startedAtMs)),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function endSupportSession(
  requestId: string,
  durationSeconds: number,
  targetStatus: 'completed' | 'cancelled' = 'completed'
): Promise<void> {
  const path = `supportRequests/${requestId}`;
  try {
    await updateDoc(doc(db, 'supportRequests', requestId), {
      status: targetStatus,
      screenSharingActive: false,
      voiceActive: false,
      durationSeconds: Math.max(0, Math.min(86400, Math.floor(durationSeconds))),
      endedAtMs: Date.now(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function sendSupportMessage(params: {
  requestId: string;
  senderId: string;
  senderName: string;
  senderRole: 'user' | 'admin';
  text: string;
}): Promise<SupportMessage> {
  const messageId = generateSafeId('msg');
  const path = `supportRequests/${params.requestId}/messages/${messageId}`;
  const safeText = clampString(params.text, 2000);
  if (!safeText) {
    throw new Error('Message text cannot be empty');
  }

  const payload = {
    messageId,
    requestId: params.requestId,
    senderId: params.senderId,
    senderName: clampString(params.senderName, 80) || 'User',
    senderRole: params.senderRole,
    text: safeText,
    createdAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'supportRequests', params.requestId, 'messages', messageId), payload);
    return {
      ...payload,
      createdAt: null,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export function subscribeToUserProfile(
  uid: string,
  onUpdate: (profile: UserProfile | null) => void
): Unsubscribe {
  const path = `users/${uid}`;
  return onSnapshot(
    doc(db, 'users', uid),
    (snap) => {
      onUpdate(snap.exists() ? (snap.data() as UserProfile) : null);
    },
    (err) => handleFirestoreError(err, OperationType.GET, path)
  );
}

export function subscribeToUserRequests(
  uid: string,
  onUpdate: (requests: SupportRequest[]) => void
): Unsubscribe {
  const path = 'supportRequests';
  const q = query(
    collection(db, 'supportRequests'),
    where('userId', '==', uid),
    limit(50)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as SupportRequest)
        .sort((a, b) => {
          const at = a.createdAt?.toMillis() ?? 0;
          const bt = b.createdAt?.toMillis() ?? 0;
          return bt - at;
        });
      onUpdate(items);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path)
  );
}

export function subscribeToAllRequestsAdmin(
  onUpdate: (requests: SupportRequest[]) => void
): Unsubscribe {
  const path = 'supportRequests';
  const q = query(collection(db, 'supportRequests'), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as SupportRequest)
        .sort((a, b) => {
          const at = a.createdAt?.toMillis() ?? 0;
          const bt = b.createdAt?.toMillis() ?? 0;
          return bt - at;
        });
      onUpdate(items);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path)
  );
}

export function subscribeToAllUsersAdmin(
  onUpdate: (users: UserProfile[]) => void
): Unsubscribe {
  const path = 'users';
  const q = query(collection(db, 'users'), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as UserProfile)
        .sort((a, b) => {
          const at = a.createdAt?.toMillis() ?? 0;
          const bt = b.createdAt?.toMillis() ?? 0;
          return bt - at;
        });
      onUpdate(items);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path)
  );
}

export function subscribeToSessionMessages(
  requestId: string,
  onUpdate: (messages: SupportMessage[]) => void
): Unsubscribe {
  const path = `supportRequests/${requestId}/messages`;
  const q = query(
    collection(db, 'supportRequests', requestId, 'messages'),
    orderBy('createdAt', 'asc'),
    limit(200)
  );
  return onSnapshot(
    q,
    (snap) => {
      onUpdate(snap.docs.map((d) => d.data() as SupportMessage));
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path)
  );
}
