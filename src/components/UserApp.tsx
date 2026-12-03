import React, { useEffect, useMemo, useRef, useState } from 'react';
import { User, signOut } from 'firebase/auth';
import {
  MonitorUp,
  MessageSquare,
  History,
  User as UserIcon,
  Home,
  PhoneCall,
  Mic,
  MicOff,
  Square,
  LogOut,
  ShieldCheck,
  Send,
  ArrowRight,
  Clock,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Smartphone,
  Headphones,
  Settings,
  HelpCircle,
  Lightbulb,
  CheckCheck,
  X,
  Download,
} from 'lucide-react';
import { auth } from '../firebase';
import {
  createSupportRequest,
  endSupportSession,
  getUserPrivateInfo,
  grantConsentAndStartSharing,
  sendSupportMessage,
  stopScreenSharingInSession,
  subscribeToSessionMessages,
  subscribeToUserRequests,
  updateSessionVoiceState,
  updateUserAccountDetails,
  updateUserPresence,
} from '../services/firestoreService';
import { signalingService, WsConnectionStatus } from '../services/signalingService';
import { isDisplayMediaSupported, webrtcManager } from '../services/webrtcService';
import {
  formatDuration,
  formatTimestamp,
  SupportMessage,
  SupportRequest,
  UserPrivateInfo,
  UserProfile,
} from '../types';
import { AgentAvatar, BrandLogo } from './BrandLogo';
import { PWAInstallButton } from './PWAInstallButton';
import { triggerZipDownload } from '../utils/downloadZip';
import { AndroidApkTopBanner } from './AndroidApkTopBanner';

type UserTab = 'home' | 'support' | 'history' | 'account';

interface UserAppProps {
  user: User;
  profile: UserProfile | null;
  isAdmin: boolean;
  firestoreConnected: boolean;
  onSwitchToAdmin: () => void;
}

export function UserApp({
  user,
  profile,
  isAdmin,
  firestoreConnected,
  onSwitchToAdmin,
}: UserAppProps) {
  const [activeTab, setActiveTab] = useState<UserTab>('home');
  const [mobileSupportPane, setMobileSupportPane] = useState<'screen' | 'chat'>('screen');
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>(signalingService.getStatus());
  const [requests, setRequests] = useState<SupportRequest[]>([]);
  const [privateInfo, setPrivateInfo] = useState<UserPrivateInfo | null>(null);
  const [showFaqModal, setShowFaqModal] = useState(false);

  // New request form state
  const [issueTitle, setIssueTitle] = useState('');
  const [issueDescription, setIssueDescription] = useState('');
  const [requestPhone, setRequestPhone] = useState('');
  const [submittingRequest, setSubmittingRequest] = useState(false);

  // Active session & WebRTC state
  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [showConsentModal, setShowConsentModal] = useState(false);
  const [localScreenMode, setLocalScreenMode] = useState<'none' | 'browser' | 'android_apk'>('none');
  const [localPreviewStream, setLocalPreviewStream] = useState<MediaStream | null>(null);
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [iceState, setIceState] = useState('new');
  const [sessionElapsedSec, setSessionElapsedSec] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);

  // History transcript drawer
  const [selectedHistoryReq, setSelectedHistoryReq] = useState<SupportRequest | null>(null);
  const [historyMessages, setHistoryMessages] = useState<SupportMessage[]>([]);

  // Account edit form
  const [editName, setEditName] = useState(profile?.displayName || user.displayName || '');
  const [editPhone, setEditPhone] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [savingAccount, setSavingAccount] = useState(false);
  const [accountSavedMsg, setAccountSavedMsg] = useState<string | null>(null);

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const activeRequest = useMemo(
    () =>
      requests.find(
        (r) =>
          r.status === 'pending' || r.status === 'accepted' || r.status === 'sharing_active'
      ) || null,
    [requests]
  );

  // Load private PII info (phone & recovery email)
  useEffect(() => {
    let active = true;
    getUserPrivateInfo(user.uid)
      .then((info) => {
        if (!active || !info) return;
        setPrivateInfo(info);
        setEditPhone(info.phoneNumber || '');
        setRequestPhone(info.phoneNumber || '');
        setEditEmail(info.email || '');
      })
      .catch(() => {
        // handled by service
      });
    return () => {
      active = false;
    };
  }, [user.uid]);

  useEffect(() => {
    if (profile?.displayName) {
      setEditName(profile.displayName);
    }
  }, [profile?.displayName]);

  // Subscribe to user's support requests
  useEffect(() => {
    const unsub = subscribeToUserRequests(user.uid, (items) => {
      setRequests(items);
    });
    return () => unsub();
  }, [user.uid]);

  // WebSocket status & connection
  useEffect(() => {
    const unsubStatus = signalingService.onStatusChange(setWsStatus);
    let mounted = true;

    user.getIdToken().then((token) => {
      if (mounted) {
        signalingService.connect(token, 'user');
      }
    });

    const unsubEvents = signalingService.onEvent((evt) => {
      if (
        evt.type === 'session:ended' &&
        activeRequest &&
        evt.requestId === activeRequest.requestId
      ) {
        webrtcManager.destroyAll();
        setLocalPreviewStream(null);
        setLocalScreenMode('none');
        setVoiceEnabled(false);
      }
    });

    return () => {
      mounted = false;
      unsubStatus();
      unsubEvents();
    };
  }, [user, activeRequest]);

  // Join active request signaling room & subscribe to messages
  useEffect(() => {
    if (!activeRequest) {
      setMessages([]);
      setSessionElapsedSec(0);
      return;
    }

    signalingService.joinRoom(activeRequest.requestId);

    webrtcManager.setCallbacks({
      onIceStateChange: (state) => setIceState(state),
      onRemoteStream: (stream) => {
        if (remoteAudioRef.current && stream) {
          remoteAudioRef.current.srcObject = stream;
        }
      },
      onLocalScreenEnded: () => {
        setLocalPreviewStream(null);
        setLocalScreenMode('none');
        if (activeRequest) {
          const elapsed = activeRequest.startedAtMs
            ? Math.floor((Date.now() - activeRequest.startedAtMs) / 1000)
            : sessionElapsedSec;
          void stopScreenSharingInSession(activeRequest.requestId, elapsed, voiceEnabled);
        }
      },
    });

    const unsubMessages = subscribeToSessionMessages(activeRequest.requestId, (msgs) => {
      setMessages(msgs);
    });

    return () => {
      unsubMessages();
    };
  }, [activeRequest?.requestId]);

  useEffect(() => {
    if (!activeRequest && (localScreenMode !== 'none' || voiceEnabled)) {
      webrtcManager.destroyAll();
      setLocalPreviewStream(null);
      setLocalScreenMode('none');
      setVoiceEnabled(false);
    }
  }, [activeRequest, localScreenMode, voiceEnabled]);

  useEffect(() => {
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = localPreviewStream;
    }
  }, [localPreviewStream]);

  // Live session duration timer (tabular-nums)
  useEffect(() => {
    if (
      !activeRequest ||
      (activeRequest.status !== 'sharing_active' && activeRequest.status !== 'accepted')
    ) {
      setSessionElapsedSec(0);
      return;
    }
    const anchor = activeRequest.startedAtMs > 0 ? activeRequest.startedAtMs : Date.now();
    const tick = () => {
      setSessionElapsedSec(Math.max(0, Math.floor((Date.now() - anchor) / 1000)));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [activeRequest?.requestId, activeRequest?.status, activeRequest?.startedAtMs]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  useEffect(() => {
    if (!selectedHistoryReq) {
      setHistoryMessages([]);
      return;
    }
    const unsub = subscribeToSessionMessages(selectedHistoryReq.requestId, setHistoryMessages);
    return () => unsub();
  }, [selectedHistoryReq?.requestId]);

  const handleCreateSupportRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);
    if (profile?.isBlocked) {
      setActionError('Your account is currently restricted from creating support requests.');
      return;
    }
    const cleanPhone = requestPhone.trim() || privateInfo?.phoneNumber || '';
    if (cleanPhone.replace(/[^\d]/g, '').length < 7) {
      setActionError('Please enter your mobile number so the support admin can identify and assist you.');
      return;
    }
    setSubmittingRequest(true);
    try {
      if (cleanPhone && cleanPhone !== (privateInfo?.phoneNumber || '')) {
        await updateUserAccountDetails(
          user.uid,
          profile?.displayName || user.displayName || 'Support User',
          cleanPhone,
          privateInfo?.email || ''
        );
        setEditPhone(cleanPhone);
      }
      const created = await createSupportRequest({
        userId: user.uid,
        userDisplayName: profile?.displayName || user.displayName || 'Support User',
        phoneNumber: cleanPhone,
        issueTitle: issueTitle.trim() || 'Screen Sharing Support Request',
        issueDescription: issueDescription.trim(),
      });
      signalingService.joinRoom(created.requestId);
      setIssueTitle('');
      setIssueDescription('');
      setActiveTab('support');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to create support request.');
    } finally {
      setSubmittingRequest(false);
    }
  };

  const handleStartScreenShareClick = async () => {
    setActionError(null);
    if (!activeRequest) {
      setActiveTab('support');
      return;
    }
    if (activeRequest.status === 'pending') {
      setActionError('Please wait for an available support admin to accept your request first.');
      return;
    }
    setShowConsentModal(true);
  };

  const handleConfirmScreenSharePermission = async () => {
    if (!activeRequest) return;
    setShowConsentModal(false);
    setActionError(null);

    try {
      signalingService.joinRoom(activeRequest.requestId);
      const result = await webrtcManager.startUserScreenShare(activeRequest.requestId);
      const startedMs = activeRequest.startedAtMs > 0 ? activeRequest.startedAtMs : Date.now();
      setLocalScreenMode(result.mode);
      setLocalPreviewStream(result.stream);

      await grantConsentAndStartSharing(activeRequest.requestId, voiceEnabled, startedMs);
      signalingService.send({
        type: 'session:consent_granted',
        requestId: activeRequest.requestId,
      });
      signalingService.send({
        type: 'session:screen_started',
        requestId: activeRequest.requestId,
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Screen capture permission was cancelled or unavailable.';
      setActionError(msg);
    }
  };

  const handleStopScreenShare = async () => {
    if (!activeRequest) return;
    setActionError(null);
    webrtcManager.stopScreenShareOnly();
    setLocalPreviewStream(null);
    setLocalScreenMode('none');
    await stopScreenSharingInSession(activeRequest.requestId, sessionElapsedSec, voiceEnabled);
  };

  const handleToggleVoice = async () => {
    if (!activeRequest) return;
    setActionError(null);
    try {
      if (!voiceEnabled) {
        await webrtcManager.enableVoiceAudio(activeRequest.requestId, 'user');
        setVoiceEnabled(true);
        setVoiceMuted(false);
        const currentStatus = activeRequest.screenSharingActive ? 'sharing_active' : 'accepted';
        const startedMs = activeRequest.startedAtMs > 0 ? activeRequest.startedAtMs : Date.now();
        await updateSessionVoiceState(
          activeRequest.requestId,
          true,
          activeRequest.consentGranted,
          activeRequest.screenSharingActive,
          currentStatus,
          startedMs
        );
      } else {
        const nextMuted = !voiceMuted;
        webrtcManager.setVoiceMuted(nextMuted);
        setVoiceMuted(nextMuted);
        signalingService.send({
          type: 'session:voice_toggle',
          requestId: activeRequest.requestId,
          muted: nextMuted,
        });
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Microphone permission was denied.');
    }
  };

  const handleEndSession = async () => {
    if (!activeRequest) return;
    setActionError(null);
    const targetStatus = activeRequest.status === 'pending' ? 'cancelled' : 'completed';
    webrtcManager.destroyAll();
    setLocalPreviewStream(null);
    setLocalScreenMode('none');
    setVoiceEnabled(false);
    signalingService.send({
      type: 'session:ended',
      requestId: activeRequest.requestId,
    });
    signalingService.leaveRoom();
    await endSupportSession(activeRequest.requestId, sessionElapsedSec, targetStatus);
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRequest || !chatInput.trim() || sendingChat) return;
    const text = chatInput.trim();
    setChatInput('');
    setSendingChat(true);
    try {
      const msg = await sendSupportMessage({
        requestId: activeRequest.requestId,
        senderId: user.uid,
        senderName: profile?.displayName || user.displayName || 'Support User',
        senderRole: 'user',
        text,
      });
      signalingService.send({
        type: 'chat:message',
        requestId: activeRequest.requestId,
        messageId: msg.messageId,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to send message.');
    } finally {
      setSendingChat(false);
    }
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAccount(true);
    setAccountSavedMsg(null);
    try {
      await updateUserAccountDetails(user.uid, editName, editPhone, editEmail);
      setAccountSavedMsg('Account settings saved.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to save account settings.');
    } finally {
      setSavingAccount(false);
    }
  };

  const handleLogout = async () => {
    webrtcManager.destroyAll();
    signalingService.disconnect();
    try {
      await updateUserPresence(user.uid, false);
    } catch {
      // ignore
    }
    await signOut(auth);
  };

  const displaySupported = isDisplayMediaSupported();
  const isSystemReady = wsStatus === 'authenticated' && firestoreConnected;
  const userName = profile?.displayName || user.displayName || 'Support User';

  return (
    <div className="min-h-screen bg-[#F4F7FE] text-[#0B1D39] flex flex-col pb-20 lg:pb-8">
      <audio ref={remoteAudioRef} autoPlay className="hidden" />

      {/* Persistent Active Screen-Sharing Notification Banner */}
      {activeRequest?.screenSharingActive && (
        <div className="sticky top-0 z-50 bg-[#0B1D39] text-white border-b border-white/10 px-4 py-2.5">
          <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
              <span className="text-xs sm:text-sm font-semibold truncate">
                Screen Sharing Active ·{' '}
                {localScreenMode === 'android_apk'
                  ? 'Android Foreground Service'
                  : 'Live Browser Capture'}
              </span>
              <span className="text-xs font-mono tabular-nums text-sky-300 shrink-0">
                {formatDuration(sessionElapsedSec)}
              </span>
            </div>
            <button
              type="button"
              onClick={handleStopScreenShare}
              className="px-3.5 py-1.5 min-h-[36px] rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              Stop Sharing
            </button>
          </div>
        </div>
      )}

      <AndroidApkTopBanner />

      {/* Royal-Blue Top Header Bar (Matches Mockup) */}
      <header className="sticky top-0 z-30 bg-gradient-to-r from-[#0B338C] via-[#1044B8] to-[#1652E5] text-white shadow-sm">
        <div className="max-w-6xl mx-auto px-4 lg:px-8 h-14 flex items-center justify-between gap-6">
          <div className="flex items-center gap-2.5 shrink-0">
            <BrandLogo size={32} />
            <span className="text-base font-bold tracking-tight whitespace-nowrap">
              Remote Help Support
            </span>
          </div>

          <nav className="hidden lg:flex items-center gap-7 text-sm font-medium text-blue-100">
            {(
              [
                ['home', 'Home'],
                ['support', 'Support'],
                ['history', 'History'],
                ['account', 'Account'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === key
                    ? 'border-white text-white font-semibold'
                    : 'border-transparent hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton variant="header" />
            {isAdmin ? (
              <button
                type="button"
                onClick={onSwitchToAdmin}
                className="px-4 py-2 min-h-[38px] rounded-xl bg-white text-[#0B1D39] text-xs font-bold hover:bg-blue-50 transition-colors whitespace-nowrap shrink-0"
              >
                Admin Console
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setActiveTab('support')}
                className="px-4 py-2 min-h-[38px] rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
              >
                {activeRequest ? 'Active Session' : 'Get Help'}
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 lg:px-8 py-6">
        {actionError && (
          <div className="mb-5 p-4 rounded-2xl border border-red-200 bg-red-50 text-red-900 text-sm flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{actionError}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="text-xs font-semibold text-red-700 hover:underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {profile?.isBlocked && (
          <div className="mb-5 p-4 rounded-2xl border border-amber-300 bg-amber-50 text-amber-950 text-sm flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Account Restricted</p>
              <p className="text-amber-800 mt-0.5">
                An administrator has restricted new support requests for this account.
              </p>
            </div>
          </div>
        )}

        {/* TAB 1: HOME DASHBOARD */}
        {activeTab === 'home' && (
          <div className="space-y-5">
            {/* Greeting Row */}
            <div className="bg-white rounded-3xl border border-slate-200/80 p-5 sm:p-6 shadow-xs flex items-center justify-between gap-4">
              <div>
                <h1 className="text-xl sm:text-2xl font-extrabold text-[#0B1D39]">
                  Hello, {userName}
                </h1>
                <p className="mt-0.5 text-sm text-slate-500">How can we help you today?</p>
              </div>
              <AgentAvatar size={52} />
            </div>

            {/* Primary Royal-Blue Start Screen Sharing Card (Matches Mockup) */}
            <button
              type="button"
              onClick={() => setActiveTab('support')}
              className="w-full text-left rounded-3xl bg-gradient-to-r from-[#1E6AE8] via-[#1652E5] to-[#0B338C] text-white p-6 sm:p-8 shadow-md hover:shadow-lg transition-all flex items-center justify-between gap-5 group"
            >
              <div className="flex items-center gap-5">
                <div className="w-16 h-16 rounded-2xl bg-white/15 flex items-center justify-center shrink-0">
                  <Headphones className="w-9 h-9 text-white" />
                </div>
                <div>
                  <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight">
                    {activeRequest ? 'Open Active Screen Share' : 'Start Screen Sharing'}
                  </h2>
                  <p className="mt-1 text-sm text-blue-100">
                    {activeRequest
                      ? `Session status: ${activeRequest.status.replace('_', ' ')}`
                      : 'Share your screen for instant help'}
                  </p>
                </div>
              </div>
              <div className="w-10 h-10 rounded-full bg-white/20 group-hover:bg-white/30 flex items-center justify-center shrink-0 transition-colors">
                <ArrowRight className="w-5 h-5 text-white" />
              </div>
            </button>

            {/* 2x2 (Mobile) / 4-Column (Desktop) Quick Action Grid */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <button
                type="button"
                onClick={() => setActiveTab('support')}
                className="rounded-2xl bg-white border border-slate-200/80 p-5 shadow-xs hover:border-[#1652E5]/50 transition-all flex flex-col items-center text-center justify-center min-h-[132px]"
              >
                <div className="w-12 h-12 rounded-2xl bg-[#EFF6FF] text-[#1652E5] flex items-center justify-center mb-3">
                  <Headphones className="w-6 h-6" />
                </div>
                <span className="text-sm font-bold text-[#0B1D39]">Contact Support</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('history')}
                className="rounded-2xl bg-white border border-slate-200/80 p-5 shadow-xs hover:border-[#1652E5]/50 transition-all flex flex-col items-center text-center justify-center min-h-[132px]"
              >
                <div className="w-12 h-12 rounded-2xl bg-[#EFF6FF] text-[#1652E5] flex items-center justify-center mb-3">
                  <History className="w-6 h-6" />
                </div>
                <span className="text-sm font-bold text-[#0B1D39]">My History</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('account')}
                className="rounded-2xl bg-white border border-slate-200/80 p-5 shadow-xs hover:border-[#1652E5]/50 transition-all flex flex-col items-center text-center justify-center min-h-[132px]"
              >
                <div className="w-12 h-12 rounded-2xl bg-[#EFF6FF] text-[#1652E5] flex items-center justify-center mb-3">
                  <Settings className="w-6 h-6" />
                </div>
                <span className="text-sm font-bold text-[#0B1D39]">Account Settings</span>
              </button>

              <button
                type="button"
                onClick={() => setShowFaqModal(true)}
                className="rounded-2xl bg-white border border-slate-200/80 p-5 shadow-xs hover:border-[#1652E5]/50 transition-all flex flex-col items-center text-center justify-center min-h-[132px]"
              >
                <div className="w-12 h-12 rounded-2xl bg-[#EFF6FF] text-[#1652E5] flex items-center justify-center mb-3">
                  <HelpCircle className="w-6 h-6" />
                </div>
                <span className="text-sm font-bold text-[#0B1D39]">Help &amp; FAQ</span>
              </button>
            </div>

            <PWAInstallButton variant="card" />

            {/* Real Connection Status Bar (Matches Mockup's "Online & Ready" bar) */}
            <div
              className={`rounded-2xl px-5 py-3.5 border flex flex-wrap items-center justify-between gap-3 ${
                isSystemReady
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <div className="flex items-center gap-2.5 text-sm font-semibold">
                <span
                  className={`w-2.5 h-2.5 rounded-full ${
                    isSystemReady ? 'bg-emerald-500' : 'bg-amber-500'
                  }`}
                />
                <span>
                  {isSystemReady
                    ? 'Online & Ready'
                    : wsStatus === 'connecting'
                    ? 'Connecting to support network...'
                    : 'Reconnecting to signaling server...'}
                </span>
              </div>
              <span className="text-xs font-mono text-slate-600">
                {profile?.devicePlatform === 'android_apk'
                  ? 'Android APK Mode'
                  : profile?.devicePlatform === 'android_web'
                  ? 'Android Web'
                  : 'Web Client'}{' '}
                · {requests.filter((r) => r.status === 'completed').length} completed sessions
              </span>
            </div>
          </div>
        )}

        {/* TAB 2: SUPPORT (SCREEN SHARING + SUPPORT CHAT) */}
        {activeTab === 'support' && (
          <div className="space-y-5">
            {!activeRequest ? (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-7 rounded-3xl bg-white border border-slate-200/80 p-6 sm:p-8 shadow-xs">
                  <h2 className="text-xl font-extrabold text-[#0B1D39]">
                    Request Remote Technical Support
                  </h2>
                  <p className="mt-1 text-sm text-slate-500">
                    Create a support request to connect with an authorized admin. Your screen is
                    only shared after you approve your device&apos;s permission dialog.
                  </p>

                  <form onSubmit={handleCreateSupportRequest} className="mt-6 space-y-4">
                    <div>
                      <label className="block text-sm font-semibold text-[#0B1D39] mb-1.5">
                        Mobile Number
                      </label>
                      <input
                        type="tel"
                        value={requestPhone}
                        onChange={(e) => setRequestPhone(e.target.value)}
                        placeholder="+91 98765 43210"
                        maxLength={24}
                        required
                        className="w-full min-h-[48px] px-4 rounded-xl bg-[#F4F7FE] border border-slate-200 text-sm font-mono tabular-nums text-[#0B1D39] placeholder:font-sans placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-semibold text-[#0B1D39] mb-1.5">
                        Issue Summary
                      </label>
                      <input
                        type="text"
                        value={issueTitle}
                        onChange={(e) => setIssueTitle(e.target.value)}
                        placeholder="e.g. App configuration error or payment settings issue"
                        maxLength={120}
                        required
                        className="w-full min-h-[48px] px-4 rounded-xl bg-[#F4F7FE] border border-slate-200 text-sm text-[#0B1D39] placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-semibold text-[#0B1D39] mb-1.5">
                        Details (Optional)
                      </label>
                      <textarea
                        rows={4}
                        value={issueDescription}
                        onChange={(e) => setIssueDescription(e.target.value)}
                        placeholder="Describe what you need help with..."
                        maxLength={1000}
                        className="w-full p-4 rounded-xl bg-[#F4F7FE] border border-slate-200 text-sm text-[#0B1D39] placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={submittingRequest || Boolean(profile?.isBlocked)}
                      className="w-full sm:w-auto min-h-[48px] px-7 rounded-xl bg-[#1652E5] hover:bg-[#1245C4] disabled:opacity-50 text-white text-sm font-semibold transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
                    >
                      <MonitorUp className="w-4 h-4" />
                      <span>
                        {submittingRequest ? 'Connecting...' : 'Request Support Session'}
                      </span>
                    </button>
                  </form>
                </div>

                <div className="lg:col-span-5 rounded-3xl bg-white border border-slate-200/80 p-6 shadow-xs space-y-4">
                  <div className="flex items-center gap-2.5 text-[#0B1D39]">
                    <ShieldCheck className="w-5 h-5 text-[#1652E5]" />
                    <h3 className="text-base font-bold">Permission-First Protection</h3>
                  </div>
                  <ol className="space-y-3 text-sm text-slate-600 list-decimal list-inside">
                    <li>Submit your request to alert available support admins.</li>
                    <li>Chat and voice support open as soon as an admin accepts.</li>
                    <li>Review the consent dialog and confirm your OS capture prompt.</li>
                    <li>A persistent indicator remains visible until you tap Stop Sharing.</li>
                  </ol>
                  {!displaySupported && (
                    <div className="p-4 rounded-2xl bg-sky-50 border border-sky-200 text-xs text-[#0B1D39] space-y-1.5">
                      <p className="font-semibold flex items-center gap-1.5">
                        <Smartphone className="w-4 h-4 text-[#1652E5]" />
                        Mobile Browser &amp; PWA Screen Capture Note
                      </p>
                      <p className="text-slate-600">
                        Installing this PWA gives you a standalone app and uses{' '}
                        <code className="font-mono">getDisplayMedia()</code> where supported by your
                        browser. Because mobile browsers restrict background OS screen capture,
                        build and install the native Android APK in{' '}
                        <code className="font-mono">/android</code> for full Android{' '}
                        <code className="font-mono">MediaProjection</code> background sharing.
                      </p>
                      <button
                        type="button"
                        onClick={() =>
                          void triggerZipDownload(
                            '/api/download/android-project.zip',
                            'remote-help-support-android.zip'
                          )
                        }
                        className="mt-2 min-h-[38px] px-3.5 rounded-xl bg-[#1652E5] hover:bg-[#1245C4] text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download Android Project ZIP</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <>
                {/* Mobile Pane Switcher: Screen Sharing | Support Chat */}
                <div className="lg:hidden grid grid-cols-2 gap-2 p-1 bg-white rounded-2xl border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setMobileSupportPane('screen')}
                    className={`min-h-[44px] rounded-xl text-xs font-bold transition-colors ${
                      mobileSupportPane === 'screen'
                        ? 'bg-[#1652E5] text-white'
                        : 'text-slate-600'
                    }`}
                  >
                    Screen Sharing
                  </button>
                  <button
                    type="button"
                    onClick={() => setMobileSupportPane('chat')}
                    className={`min-h-[44px] rounded-xl text-xs font-bold transition-colors ${
                      mobileSupportPane === 'chat'
                        ? 'bg-[#1652E5] text-white'
                        : 'text-slate-600'
                    }`}
                  >
                    Support Chat ({messages.length})
                  </button>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                  {/* Left: Screen Sharing Status Screen (Matches Mockup Screen 4) */}
                  <div
                    className={`lg:col-span-6 rounded-3xl bg-white border border-slate-200/80 p-6 sm:p-8 shadow-xs ${
                      mobileSupportPane === 'chat' ? 'hidden lg:block' : 'block'
                    }`}
                  >
                    {activeRequest.screenSharingActive ? (
                      <div className="flex flex-col items-center text-center">
                        <div className="w-20 h-20 rounded-full bg-emerald-500 text-white flex items-center justify-center shadow-md">
                          <CheckCircle2 className="w-11 h-11" />
                        </div>
                        <h2 className="mt-5 text-2xl font-extrabold text-[#0B1D39]">
                          Screen Sharing is Active!
                        </h2>
                        <p className="mt-1.5 text-sm text-slate-500 max-w-sm">
                          Your screen is now being shared with our support team (
                          {activeRequest.adminName || 'Authorized Admin'}).
                        </p>

                        {/* Session Time Card */}
                        <div className="mt-6 w-full max-w-sm rounded-2xl bg-[#F4F7FE] border border-slate-200/80 p-4 flex items-center justify-center gap-4">
                          <div className="w-11 h-11 rounded-full bg-white text-[#1652E5] flex items-center justify-center shadow-xs">
                            <Clock className="w-6 h-6" />
                          </div>
                          <div className="text-left">
                            <div className="text-xs font-medium text-slate-500">Session Time</div>
                            <div className="text-2xl font-extrabold font-mono tabular-nums text-[#0B1D39]">
                              {formatDuration(sessionElapsedSec)}
                            </div>
                          </div>
                        </div>

                        {localPreviewStream && (
                          <div className="mt-5 w-full rounded-2xl overflow-hidden border border-slate-200 bg-black">
                            <video
                              ref={localVideoRef}
                              autoPlay
                              muted
                              playsInline
                              className="w-full max-h-52 object-contain"
                            />
                          </div>
                        )}

                        <button
                          type="button"
                          onClick={handleStopScreenShare}
                          className="mt-6 w-full max-w-sm min-h-[50px] rounded-2xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold shadow-sm transition-colors flex items-center justify-center gap-2.5"
                        >
                          <Square className="w-4 h-4 fill-current" />
                          <span>Stop Sharing</span>
                        </button>

                        {/* Minimize Tip Box */}
                        <div className="mt-4 w-full max-w-sm rounded-2xl bg-slate-50 border border-slate-200 p-3.5 flex items-center gap-3 text-left">
                          <Lightbulb className="w-5 h-5 text-amber-500 shrink-0" />
                          <p className="text-xs text-slate-600 leading-snug">
                            You can minimize the app, sharing will continue while Android&apos;s
                            visible foreground service notification remains active.
                          </p>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-5">
                        <div className="flex items-start justify-between gap-4">
                          <div>
                            <p className="text-xs font-mono text-slate-400">
                              {activeRequest.requestId}
                            </p>
                            <h2 className="mt-1 text-xl font-extrabold text-[#0B1D39]">
                              {activeRequest.issueTitle}
                            </h2>
                            <p className="mt-1 text-sm text-slate-600">
                              {activeRequest.status === 'pending'
                                ? 'Waiting for an available administrator to accept your support request...'
                                : `Connected with ${activeRequest.adminName || 'Support Admin'}. Approve permission below when ready to share your screen.`}
                            </p>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="text-xs text-slate-400">Elapsed</div>
                            <div className="text-lg font-mono tabular-nums font-bold text-[#0B1D39]">
                              {formatDuration(sessionElapsedSec)}
                            </div>
                          </div>
                        </div>

                        <div className="rounded-2xl bg-[#F4F7FE] border border-slate-200 p-6 text-center space-y-2">
                          <MonitorUp className="w-10 h-10 text-[#1652E5] mx-auto" />
                          <p className="text-sm font-bold text-[#0B1D39]">
                            {activeRequest.status === 'pending'
                              ? 'Awaiting Admin Acceptance'
                              : 'Ready for Permission-Approved Capture'}
                          </p>
                          <p className="text-xs text-slate-500 max-w-sm mx-auto">
                            ICE State: <span className="font-mono">{iceState}</span> · Consent:{' '}
                            {activeRequest.consentGranted ? 'Approved' : 'Pending'}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-3">
                          <button
                            type="button"
                            onClick={handleStartScreenShareClick}
                            disabled={activeRequest.status === 'pending'}
                            className="flex-1 min-h-[48px] px-5 rounded-xl bg-[#1652E5] hover:bg-[#1245C4] disabled:opacity-50 text-white text-sm font-bold transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
                          >
                            <MonitorUp className="w-4 h-4" />
                            <span>Start Screen Sharing</span>
                          </button>

                          {activeRequest.status !== 'pending' && (
                            <button
                              type="button"
                              onClick={handleToggleVoice}
                              className="min-h-[48px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-sm font-semibold text-[#0B1D39] flex items-center gap-2 whitespace-nowrap"
                            >
                              {!voiceEnabled ? (
                                <>
                                  <PhoneCall className="w-4 h-4 text-[#1652E5]" />
                                  <span>Voice</span>
                                </>
                              ) : voiceMuted ? (
                                <>
                                  <MicOff className="w-4 h-4 text-red-600" />
                                  <span>Unmute</span>
                                </>
                              ) : (
                                <>
                                  <Mic className="w-4 h-4 text-[#1652E5]" />
                                  <span>Mute</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Voice & End Session Bar */}
                    <div className="mt-6 pt-5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                      {activeRequest.status !== 'pending' && activeRequest.screenSharingActive && (
                        <button
                          type="button"
                          onClick={handleToggleVoice}
                          className="min-h-[44px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-[#0B1D39] flex items-center gap-2"
                        >
                          {!voiceEnabled ? (
                            <>
                              <PhoneCall className="w-4 h-4 text-[#1652E5]" />
                              <span>Enable Voice Call</span>
                            </>
                          ) : voiceMuted ? (
                            <>
                              <MicOff className="w-4 h-4 text-red-600" />
                              <span>Unmute Mic</span>
                            </>
                          ) : (
                            <>
                              <Mic className="w-4 h-4 text-[#1652E5]" />
                              <span>Mute Mic</span>
                            </>
                          )}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={handleEndSession}
                        className="min-h-[44px] px-4 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-semibold ml-auto"
                      >
                        {activeRequest.status === 'pending' ? 'Cancel Request' : 'End Support Session'}
                      </button>
                    </div>
                  </div>

                  {/* Right: Support Chat Panel (Matches Mockup Screen 5) */}
                  <div
                    className={`lg:col-span-6 rounded-3xl bg-white border border-slate-200/80 shadow-xs overflow-hidden flex flex-col h-[560px] ${
                      mobileSupportPane === 'screen' ? 'hidden lg:flex' : 'flex'
                    }`}
                  >
                    <div className="px-5 py-3.5 bg-[#0F4AC8] text-white flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <AgentAvatar size={36} />
                        <div>
                          <div className="text-sm font-bold">Support Chat</div>
                          <div className="text-[11px] text-blue-100">
                            {activeRequest.adminName || 'Support Team'}
                          </div>
                        </div>
                      </div>
                      {activeRequest.status !== 'pending' && (
                        <button
                          type="button"
                          onClick={handleToggleVoice}
                          aria-label="Toggle voice call"
                          className="w-9 h-9 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center"
                        >
                          {voiceEnabled && !voiceMuted ? (
                            <Mic className="w-4 h-4 text-white" />
                          ) : (
                            <Headphones className="w-4 h-4 text-white" />
                          )}
                        </button>
                      )}
                    </div>

                    <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-[#F4F7FE]">
                      {messages.length === 0 ? (
                        <div className="h-full flex flex-col items-center justify-center text-center text-slate-400 text-sm px-6">
                          <MessageSquare className="w-8 h-8 mb-2 text-slate-300" />
                          <p>Say hello or describe your screen problem here.</p>
                        </div>
                      ) : (
                        messages.map((m) => {
                          const isMe = m.senderId === user.uid;
                          return (
                            <div
                              key={m.messageId}
                              className={`flex items-end gap-2 ${
                                isMe ? 'justify-end' : 'justify-start'
                              }`}
                            >
                              {!isMe && <AgentAvatar size={32} />}
                              <div
                                className={`max-w-[78%] px-4 py-2.5 rounded-2xl text-sm shadow-2xs ${
                                  isMe
                                    ? 'bg-[#DBEAFE] text-[#0B1D39] rounded-br-sm'
                                    : 'bg-white border border-slate-200/80 text-[#0B1D39] rounded-bl-sm'
                                }`}
                              >
                                <p className="leading-relaxed">{m.text}</p>
                                <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-slate-500">
                                  <span>{formatTimestamp(m.createdAt)}</span>
                                  {isMe && <CheckCheck className="w-3 h-3 text-[#1652E5]" />}
                                </div>
                              </div>
                            </div>
                          );
                        })
                      )}
                      <div ref={chatEndRef} />
                    </div>

                    <form
                      onSubmit={handleSendChat}
                      className="p-3 bg-white border-t border-slate-200 flex items-center gap-2"
                    >
                      <input
                        type="text"
                        value={chatInput}
                        onChange={(e) => setChatInput(e.target.value)}
                        placeholder="Type a message..."
                        maxLength={2000}
                        className="flex-1 min-h-[44px] px-4 rounded-full bg-[#F4F7FE] border border-slate-200 text-sm text-[#0B1D39] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
                      />
                      <button
                        type="submit"
                        disabled={!chatInput.trim() || sendingChat}
                        aria-label="Send message"
                        className="min-h-[44px] min-w-[44px] rounded-full bg-[#1652E5] hover:bg-[#1245C4] disabled:opacity-50 text-white flex items-center justify-center transition-colors"
                      >
                        <Send className="w-4 h-4" />
                      </button>
                    </form>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 3: MY SUPPORT HISTORY (Matches Mockup Screen 6) */}
        {activeTab === 'history' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 space-y-3">
              <div className="flex items-center justify-between px-1">
                <h2 className="text-xl font-extrabold text-[#0B1D39]">My Support History</h2>
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  {requests.length} sessions
                </span>
              </div>

              {requests.length === 0 ? (
                <div className="rounded-3xl bg-white border border-slate-200 p-10 text-center text-slate-500 text-sm">
                  <Clock className="w-8 h-8 mx-auto text-slate-300 mb-2" />
                  <p>No support sessions recorded yet.</p>
                </div>
              ) : (
                requests.map((req) => (
                  <div
                    key={req.requestId}
                    className={`rounded-2xl bg-white border p-4 sm:p-5 shadow-xs flex items-center justify-between gap-4 transition-colors ${
                      selectedHistoryReq?.requestId === req.requestId
                        ? 'border-[#1652E5]'
                        : 'border-slate-200/80'
                    }`}
                  >
                    <div className="flex items-start gap-3.5 min-w-0">
                      <div className="mt-0.5 shrink-0">
                        {req.status === 'completed' ? (
                          <div className="w-9 h-9 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center">
                            <CheckCircle2 className="w-5 h-5" />
                          </div>
                        ) : req.status === 'rejected' || req.status === 'cancelled' ? (
                          <div className="w-9 h-9 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center">
                            <XCircle className="w-5 h-5" />
                          </div>
                        ) : (
                          <div className="w-9 h-9 rounded-full bg-blue-100 text-[#1652E5] flex items-center justify-center">
                            <Clock className="w-5 h-5" />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-[#0B1D39] truncate">
                          {req.status === 'completed'
                            ? 'Session Completed'
                            : req.issueTitle}
                        </p>
                        <p className="text-xs text-slate-500 truncate mt-0.5">{req.issueTitle}</p>
                        <p className="mt-1 text-xs text-slate-500">
                          {formatTimestamp(req.createdAt)} · Duration:{' '}
                          <span className="font-mono tabular-nums font-semibold text-[#0B1D39]">
                            {formatDuration(req.durationSeconds)}
                          </span>
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setSelectedHistoryReq(req)}
                      className="min-h-[38px] px-4 rounded-xl bg-[#F4F7FE] hover:bg-blue-100 text-[#1652E5] text-xs font-bold transition-colors shrink-0"
                    >
                      View
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="lg:col-span-5 rounded-3xl bg-white border border-slate-200/80 p-6 shadow-xs h-fit">
              {!selectedHistoryReq ? (
                <div className="h-56 flex flex-col items-center justify-center text-center text-slate-400 text-sm">
                  <MessageSquare className="w-8 h-8 mb-2 text-slate-300" />
                  <p>Tap View on any session to inspect details and chat transcript.</p>
                </div>
              ) : (
                <div className="space-y-4">
                  <div>
                    <p className="text-xs font-mono text-slate-400">
                      {selectedHistoryReq.requestId}
                    </p>
                    <h3 className="text-lg font-bold text-[#0B1D39] mt-1">
                      {selectedHistoryReq.issueTitle}
                    </h3>
                    <p className="text-xs text-slate-500 mt-1">
                      Admin: {selectedHistoryReq.adminName || 'Unassigned'} · Status:{' '}
                      <span className="capitalize">{selectedHistoryReq.status}</span>
                    </p>
                    {selectedHistoryReq.issueDescription && (
                      <p className="mt-2 text-sm text-slate-600">
                        {selectedHistoryReq.issueDescription}
                      </p>
                    )}
                    {selectedHistoryReq.rejectionReason && (
                      <p className="mt-2 text-xs text-red-700">
                        Decline reason: {selectedHistoryReq.rejectionReason}
                      </p>
                    )}
                  </div>
                  <div className="border-t border-slate-100 pt-4">
                    <h4 className="text-xs font-bold text-slate-500 mb-3">Chat Transcript</h4>
                    <div className="space-y-2.5 max-h-80 overflow-y-auto">
                      {historyMessages.length === 0 ? (
                        <p className="text-xs text-slate-400">No chat messages in this session.</p>
                      ) : (
                        historyMessages.map((m) => (
                          <div key={m.messageId} className="text-sm">
                            <span className="font-semibold text-[#0B1D39]">{m.senderName}: </span>
                            <span className="text-slate-600">{m.text}</span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 4: ACCOUNT SETTINGS */}
        {activeTab === 'account' && (
          <div className="max-w-2xl space-y-6">
            <div className="rounded-3xl bg-white border border-slate-200/80 p-6 sm:p-8 shadow-xs">
              <h2 className="text-xl font-extrabold text-[#0B1D39]">Account Settings</h2>
              <p className="mt-1 text-sm text-slate-500">
                Your contact information is stored privately and visible only to you and
                authorized support administrators.
              </p>

              {accountSavedMsg && (
                <div className="mt-4 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm">
                  {accountSavedMsg}
                </div>
              )}

              <form onSubmit={handleSaveAccount} className="mt-5 space-y-4">
                <div>
                  <label className="block text-sm font-semibold text-[#0B1D39] mb-1.5">
                    Display Name
                  </label>
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    maxLength={80}
                    required
                    className="w-full min-h-[46px] px-4 rounded-xl bg-[#F4F7FE] border border-slate-200 text-sm text-[#0B1D39] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
                  />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-[#0B1D39] mb-1.5">
                    Mobile Number
                  </label>
                  <input
                    type="tel"
                    value={editPhone}
                    onChange={(e) => setEditPhone(e.target.value)}
                    placeholder="+91 98765 43210"
                    maxLength={24}
                    className="w-full min-h-[46px] px-4 rounded-xl bg-[#F4F7FE] border border-slate-200 text-sm font-mono tabular-nums text-[#0B1D39] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
                  />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-[#0B1D39] mb-1.5">
                    Email Address
                  </label>
                  <input
                    type="email"
                    value={editEmail}
                    onChange={(e) => setEditEmail(e.target.value)}
                    maxLength={160}
                    className="w-full min-h-[46px] px-4 rounded-xl bg-[#F4F7FE] border border-slate-200 text-sm text-[#0B1D39] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
                  />
                </div>

                <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
                  <button
                    type="submit"
                    disabled={savingAccount}
                    className="min-h-[46px] px-6 rounded-xl bg-[#1652E5] hover:bg-[#1245C4] text-white text-sm font-semibold transition-colors whitespace-nowrap"
                  >
                    {savingAccount ? 'Saving...' : 'Save Changes'}
                  </button>

                  <button
                    type="button"
                    onClick={handleLogout}
                    className="min-h-[46px] px-5 rounded-xl border border-red-200 text-red-700 hover:bg-red-50 text-sm font-semibold transition-colors flex items-center gap-2 whitespace-nowrap"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>Sign Out</span>
                  </button>
                </div>
              </form>
            </div>

            <div className="rounded-3xl bg-white border border-slate-200/80 p-6 shadow-xs space-y-2 text-sm text-slate-600">
              <h3 className="text-base font-bold text-[#0B1D39]">
                Privacy &amp; Screen-Capture Guarantee
              </h3>
              <p>
                Remote Help Support never captures or records your screen silently. Every session
                requires your explicit consent and triggers your device&apos;s system permission
                prompt.
              </p>
              <p className="font-mono text-xs text-slate-400 pt-1">User ID: {user.uid}</p>
              <div className="pt-3 flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={() =>
                    void triggerZipDownload(
                      '/api/download/android-project.zip',
                      'remote-help-support-android.zip'
                    )
                  }
                  className="min-h-[42px] px-4 rounded-xl bg-[#1652E5] hover:bg-[#1245C4] text-white text-xs font-bold inline-flex items-center gap-2 transition-colors"
                >
                  <Download className="w-4 h-4" />
                  <span>Download Android ZIP</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void triggerZipDownload(
                      '/api/download/full-project.zip',
                      'remote-help-support-project.zip'
                    )
                  }
                  className="min-h-[42px] px-4 rounded-xl border border-slate-200 bg-[#F4F7FE] hover:bg-blue-50 text-[#0B1D39] text-xs font-bold inline-flex items-center gap-2 transition-colors"
                >
                  <Download className="w-4 h-4 text-[#1652E5]" />
                  <span>Download Full Project ZIP</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Fixed Mobile Bottom Navigation Bar: Home | Support | History | Account */}
      <nav className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 pb-safe">
        <div className="grid grid-cols-4 h-16 items-center">
          {(
            [
              { id: 'home', label: 'Home', Icon: Home },
              { id: 'support', label: 'Support', Icon: Headphones },
              { id: 'history', label: 'History', Icon: History },
              { id: 'account', label: 'Account', Icon: UserIcon },
            ] as const
          ).map(({ id, label, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`min-h-[48px] flex flex-col items-center justify-center gap-1 transition-colors ${
                  active ? 'text-[#1652E5]' : 'text-slate-500 hover:text-[#0B1D39]'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[11px] font-semibold leading-none">{label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Explicit Screen-Capture Consent & Permission Modal */}
      {showConsentModal && (
        <div className="fixed inset-0 z-50 bg-[#0B1D39]/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 border border-slate-200 shadow-xl">
            <div className="w-12 h-12 rounded-2xl bg-sky-50 text-[#1652E5] flex items-center justify-center mb-4">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <h3 className="text-xl font-extrabold text-[#0B1D39]">Approve Live Screen Sharing</h3>
            <p className="mt-2 text-sm text-slate-600 leading-relaxed">
              Your authorized support admin ({activeRequest?.adminName || 'Support Specialist'})
              will view your screen in real time to help resolve your issue.
            </p>
            <ul className="mt-4 space-y-2 text-xs text-slate-600 bg-[#F4F7FE] p-4 rounded-2xl border border-slate-200/80">
              <li>• Your device will show its official system screen-capture prompt next.</li>
              <li>• No screen recording is stored by default.</li>
              <li>• A visible notification stays active; tap Stop Sharing anytime.</li>
            </ul>

            <div className="mt-6 flex flex-col sm:flex-row gap-2.5">
              <button
                type="button"
                onClick={() => setShowConsentModal(false)}
                className="flex-1 min-h-[46px] rounded-xl border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
              >
                Decline
              </button>
              <button
                type="button"
                onClick={handleConfirmScreenSharePermission}
                className="flex-1 min-h-[46px] rounded-xl bg-[#1652E5] hover:bg-[#1245C4] text-white text-sm font-semibold transition-colors whitespace-nowrap"
              >
                Allow &amp; Choose Screen
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Help & FAQ Modal */}
      {showFaqModal && (
        <div className="fixed inset-0 z-50 bg-[#0B1D39]/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 border border-slate-200 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-extrabold text-[#0B1D39]">Help &amp; FAQ</h3>
              <button
                type="button"
                onClick={() => setShowFaqModal(false)}
                aria-label="Close Help"
                className="w-9 h-9 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-sm text-slate-600">
              <div>
                <p className="font-bold text-[#0B1D39]">Can an admin see my screen without asking?</p>
                <p className="mt-0.5">
                  No. Screen sharing only begins after an admin accepts your request AND you approve
                  both the in-app consent prompt and your device&apos;s system capture dialog.
                </p>
              </div>
              <div>
                <p className="font-bold text-[#0B1D39]">Can I minimize the app while sharing on Android?</p>
                <p className="mt-0.5">
                  Yes, inside the native Android APK, sharing continues under Android&apos;s official
                  foreground service with a persistent notification and one-tap Stop Sharing button.
                </p>
              </div>
              <div>
                <p className="font-bold text-[#0B1D39]">Are recordings saved?</p>
                <p className="mt-0.5">
                  No screen recordings are stored by default. Live video streams directly over
                  encrypted WebRTC and stops immediately when you tap Stop Sharing or End Session.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
