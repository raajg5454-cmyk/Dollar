import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutDashboard,
  Headphones,
  Users,
  History,
  Settings,
  LogOut,
  Check,
  X,
  Send,
  Mic,
  MicOff,
  PhoneCall,
  Ban,
  ShieldCheck,
  Search,
  Clock,
  Square,
  Smartphone,
  UserCheck,
  CheckCircle2,
  MonitorPlay,
  Download,
  KeyRound,
} from 'lucide-react';
import {
  acceptSupportRequest,
  AuthSessionPayload,
  endSupportSession,
  getActiveAuthToken,
  logoutUnified,
  rejectSupportRequest,
  resetUserPasswordAdmin,
  sendSupportMessage,
  setAdminRole,
  setUserBlockedStatus,
  subscribeToAdminUsersDirectory,
  subscribeToSessionMessages,
  subscribeToSupportRequests,
  updateUserPresence,
} from '../services/dataService';
import { signalingService, WsConnectionStatus } from '../services/signalingService';
import { StreamStats, webrtcManager } from '../services/webrtcService';
import {
  AdminUser,
  formatDuration,
  formatTimestamp,
  SupportMessage,
  SupportRequest,
  toMillis,
  UserPrivateInfo,
  UserProfile,
} from '../types';
import { AgentAvatar, BrandLogo } from './BrandLogo';
import { triggerZipDownload } from '../utils/downloadZip';

type AdminTab = 'overview' | 'live' | 'users' | 'history' | 'settings';

interface AdminConsoleProps {
  session: AuthSessionPayload;
  onSwitchToUserApp: () => void;
}

export function AdminConsole({ session, onSwitchToUserApp }: AdminConsoleProps) {
  const user = session.sessionUser;
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>(signalingService.getStatus());
  const [allUsers, setAllUsers] = useState<UserProfile[]>([]);
  const [adminUsers, setAdminUsers] = useState<AdminUser[]>([]);
  const [userPrivateMap, setUserPrivateMap] = useState<Record<string, UserPrivateInfo>>({});
  const [allRequests, setAllRequests] = useState<SupportRequest[]>([]);
  const [wsOnlineUids, setWsOnlineUids] = useState<string[]>([]);

  // Live Support selection & WebRTC viewer state
  const [selectedReqId, setSelectedReqId] = useState<string | null>(null);
  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [streamStats, setStreamStats] = useState<StreamStats>({
    iceState: 'new',
    resolution: 'Waiting for stream',
    fps: 0,
    bitrateKbps: 0,
  });
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [sessionElapsedSec, setSessionElapsedSec] = useState(0);
  const [rejectTargetId, setRejectTargetId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [resetTargetUser, setResetTargetUser] = useState<UserProfile | null>(null);
  const [resetPasswordInput, setResetPasswordInput] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // User & History filters
  const [userSearch, setUserSearch] = useState('');
  const [requestFilter, setRequestFilter] = useState<
    'all' | 'pending' | 'active' | 'completed' | 'rejected'
  >('all');
  const [historyUserUid, setHistoryUserUid] = useState<string | null>(null);

  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const spotlightVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const unsubDir = subscribeToAdminUsersDirectory(({ users, privateInfos, admins }) => {
      setAllUsers(users);
      setUserPrivateMap(privateInfos);
      setAdminUsers(admins);
    });
    const unsubReqs = subscribeToSupportRequests(setAllRequests);
    return () => {
      unsubDir();
      unsubReqs();
    };
  }, []);

  useEffect(() => {
    const unsubStatus = signalingService.onStatusChange(setWsStatus);
    let mounted = true;
    void getActiveAuthToken().then((token) => {
      if (mounted && token) {
        signalingService.connect(token, 'admin');
      }
    });

    const unsubEvents = signalingService.onEvent((evt) => {
      if (evt.type === 'presence:update' && Array.isArray(evt.onlineUserUids)) {
        setWsOnlineUids(evt.onlineUserUids.filter((id): id is string => typeof id === 'string'));
      }
    });

    return () => {
      mounted = false;
      unsubStatus();
      unsubEvents();
    };
  }, [user.uid]);

  const selectedRequest = useMemo(
    () => allRequests.find((r) => r.requestId === selectedReqId) || null,
    [allRequests, selectedReqId]
  );

  useEffect(() => {
    if (selectedReqId && allRequests.some((r) => r.requestId === selectedReqId)) return;
    const priority =
      allRequests.find((r) => r.status === 'sharing_active' || r.status === 'accepted') ||
      allRequests.find((r) => r.status === 'pending') ||
      null;
    if (priority) {
      setSelectedReqId(priority.requestId);
    }
  }, [allRequests, selectedReqId]);

  useEffect(() => {
    if (!selectedRequest) {
      setMessages([]);
      setRemoteStream(null);
      return;
    }

    const active =
      selectedRequest.status === 'accepted' ||
      selectedRequest.status === 'sharing_active' ||
      selectedRequest.status === 'pending';

    if (active) {
      signalingService.joinRoom(selectedRequest.requestId);
      webrtcManager.setCallbacks({
        onRemoteStream: (stream) => setRemoteStream(stream),
        onStats: (stats) => setStreamStats(stats),
        onIceStateChange: (ice) => setStreamStats((prev) => ({ ...prev, iceState: ice })),
      });
      void webrtcManager.initPeerConnection(selectedRequest.requestId, 'admin');
    } else {
      webrtcManager.destroyAll();
      setRemoteStream(null);
      setVoiceEnabled(false);
    }

    const unsubMsgs = subscribeToSessionMessages(selectedRequest.requestId, setMessages);
    return () => {
      unsubMsgs();
    };
  }, [selectedRequest?.requestId, selectedRequest?.status]);

  useEffect(() => {
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = remoteStream;
    }
    if (spotlightVideoRef.current) {
      spotlightVideoRef.current.srcObject = remoteStream;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = remoteStream;
    }
  }, [remoteStream, activeTab]);

  useEffect(() => {
    if (
      !selectedRequest ||
      (selectedRequest.status !== 'accepted' && selectedRequest.status !== 'sharing_active')
    ) {
      setSessionElapsedSec(selectedRequest?.durationSeconds || 0);
      return;
    }
    const anchor = selectedRequest.startedAtMs > 0 ? selectedRequest.startedAtMs : Date.now();
    const tick = () => {
      setSessionElapsedSec(Math.max(0, Math.floor((Date.now() - anchor) / 1000)));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [selectedRequest?.requestId, selectedRequest?.status, selectedRequest?.startedAtMs]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const permissionGrantedRequests = useMemo(
    () =>
      allRequests.filter(
        (r) =>
          r.consentGranted &&
          (r.status === 'sharing_active' || r.status === 'accepted')
      ),
    [allRequests]
  );

  const metrics = useMemo(() => {
    const onlineSet = new Set(wsOnlineUids);
    allUsers.forEach((u) => {
      if (u.isOnline) onlineSet.add(u.uid);
    });
    return {
      totalUsers: allUsers.length,
      onlineUsers: onlineSet.size,
      pendingRequests: allRequests.filter((r) => r.status === 'pending').length,
      permissionGrantedCount: permissionGrantedRequests.length,
      activeSessions: allRequests.filter(
        (r) => r.status === 'accepted' || r.status === 'sharing_active'
      ).length,
      completedSessions: allRequests.filter((r) => r.status === 'completed').length,
    };
  }, [allUsers, allRequests, wsOnlineUids, permissionGrantedRequests.length]);

  const recentActivity = useMemo(() => {
    const reqEvents = allRequests.slice(0, 5).map((r) => ({
      id: r.requestId,
      title:
        r.status === 'completed'
          ? 'Session completed'
          : r.status === 'sharing_active'
          ? 'Screen sharing live'
          : r.status === 'pending'
          ? 'New support request'
          : `Session ${r.status}`,
      subtitle: `${r.userDisplayName} · ${formatTimestamp(r.updatedAt || r.createdAt)}`,
      kind: r.status === 'completed' ? 'completed' : 'request',
      ts: toMillis(r.updatedAt || r.createdAt),
    }));

    const userEvents = allUsers.slice(0, 3).map((u) => ({
      id: `user_${u.uid}`,
      title: 'User account active',
      subtitle: `${u.displayName} · ${formatTimestamp(u.createdAt)}`,
      kind: 'user',
      ts: toMillis(u.createdAt),
    }));

    return [...reqEvents, ...userEvents].sort((a, b) => b.ts - a.ts).slice(0, 6);
  }, [allRequests, allUsers]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return allUsers;
    return allUsers.filter((u) => {
      const priv = userPrivateMap[u.uid];
      return (
        u.displayName.toLowerCase().includes(q) ||
        u.uid.toLowerCase().includes(q) ||
        (priv?.phoneNumber || '').toLowerCase().includes(q) ||
        (priv?.email || '').toLowerCase().includes(q)
      );
    });
  }, [allUsers, userPrivateMap, userSearch]);

  const filteredRequests = useMemo(() => {
    if (requestFilter === 'all') return allRequests;
    if (requestFilter === 'active') {
      return allRequests.filter(
        (r) => r.status === 'accepted' || r.status === 'sharing_active'
      );
    }
    return allRequests.filter((r) => r.status === requestFilter);
  }, [allRequests, requestFilter]);

  const handleAccept = async (req: SupportRequest) => {
    setErrorMsg(null);
    try {
      await acceptSupportRequest(req.requestId);
      setSelectedReqId(req.requestId);
      setActiveTab('live');
      signalingService.joinRoom(req.requestId);
      signalingService.send({ type: 'session:accepted', requestId: req.requestId });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to accept request.');
    }
  };

  const handleConfirmReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTargetId) return;
    setErrorMsg(null);
    try {
      await rejectSupportRequest(rejectTargetId, rejectReason);
      signalingService.send({ type: 'session:rejected', requestId: rejectTargetId });
      setRejectTargetId(null);
      setRejectReason('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to reject request.');
    }
  };

  const handleAdminEndSession = async (req: SupportRequest) => {
    setErrorMsg(null);
    try {
      webrtcManager.destroyAll();
      setRemoteStream(null);
      setVoiceEnabled(false);
      signalingService.send({ type: 'session:ended', requestId: req.requestId });
      await endSupportSession(req.requestId, sessionElapsedSec, 'completed');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to end session.');
    }
  };

  const handleToggleAdminVoice = async () => {
    if (!selectedRequest) return;
    setErrorMsg(null);
    try {
      if (!voiceEnabled) {
        await webrtcManager.enableVoiceAudio(selectedRequest.requestId, 'admin');
        setVoiceEnabled(true);
        setVoiceMuted(false);
      } else {
        const nextMuted = !voiceMuted;
        webrtcManager.setVoiceMuted(nextMuted);
        setVoiceMuted(nextMuted);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Microphone access denied.');
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRequest || !chatInput.trim() || sendingChat) return;
    const text = chatInput.trim();
    setChatInput('');
    setSendingChat(true);
    try {
      const msg = await sendSupportMessage({
        requestId: selectedRequest.requestId,
        senderRole: 'admin',
        text,
      });
      signalingService.send({
        type: 'chat:message',
        requestId: selectedRequest.requestId,
        messageId: msg.messageId,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to send message.');
    } finally {
      setSendingChat(false);
    }
  };

  const handleToggleBlock = async (target: UserProfile) => {
    setErrorMsg(null);
    try {
      await setUserBlockedStatus(target.uid, !target.isBlocked);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update user status.');
    }
  };

  const handleToggleAdminRole = async (target: UserProfile) => {
    setErrorMsg(null);
    const currentlyAdmin = adminUsers.some((a) => a.uid === target.uid);
    try {
      await setAdminRole(target.uid, !currentlyAdmin);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update admin role.');
    }
  };

  const handleConfirmResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTargetUser) return;
    setErrorMsg(null);
    if (resetPasswordInput.length < 6) {
      setErrorMsg('New password must be at least 6 characters.');
      return;
    }
    try {
      await resetUserPasswordAdmin(resetTargetUser.uid, resetPasswordInput);
      setResetTargetUser(null);
      setResetPasswordInput('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to reset user password.');
    }
  };

  const handleLogout = async () => {
    webrtcManager.destroyAll();
    signalingService.disconnect();
    await updateUserPresence(false);
    await logoutUnified();
  };

  const spotlightRequest =
    selectedRequest ||
    allRequests.find((r) => r.status === 'sharing_active' || r.status === 'accepted') ||
    allRequests.find((r) => r.status === 'pending') ||
    null;

  return (
    <div className="min-h-screen bg-[#F4F7FE] text-[#0B1D39] flex flex-col lg:flex-row">
      <audio ref={remoteAudioRef} autoPlay className="hidden" />

      {/* Deep Navy Left Sidebar (Matches Mockup Screen 7) */}
      <aside className="bg-[#071A46] text-white lg:w-64 lg:min-h-screen shrink-0 flex flex-col">
        <div className="px-5 py-6 border-b border-white/10 flex items-center justify-between lg:flex-col lg:text-center gap-3">
          <div className="flex items-center lg:flex-col gap-3">
            <BrandLogo size={46} />
            <div>
              <div className="text-base font-extrabold leading-tight">Remote Help</div>
              <div className="text-xs font-semibold text-blue-200">Support</div>
            </div>
          </div>

          <button
            type="button"
            onClick={onSwitchToUserApp}
            className="lg:hidden px-3 py-1.5 rounded-lg bg-white/10 text-xs font-medium whitespace-nowrap"
          >
            User View
          </button>
        </div>

        <nav className="flex lg:flex-col overflow-x-auto p-3.5 gap-1.5">
          {(
            [
              { id: 'overview', label: 'Dashboard', Icon: LayoutDashboard },
              { id: 'live', label: 'Live Support', Icon: Headphones },
              { id: 'users', label: 'Users', Icon: Users },
              { id: 'history', label: 'Support History', Icon: History },
              { id: 'settings', label: 'Settings', Icon: Settings },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-semibold flex items-center gap-3 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === id
                  ? 'bg-[#1652E5] text-white shadow-sm'
                  : 'text-slate-300 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{label}</span>
            </button>
          ))}

          <button
            type="button"
            onClick={handleLogout}
            className="lg:mt-2 min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-semibold flex items-center gap-3 text-slate-300 hover:bg-white/10 hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            <span>Logout</span>
          </button>
        </nav>

        <div className="hidden lg:block mt-auto p-4 border-t border-white/10 space-y-2">
          <button
            type="button"
            onClick={onSwitchToUserApp}
            className="w-full min-h-[40px] px-3 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold text-white transition-colors"
          >
            Switch to User App
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="bg-white border-b border-slate-200 px-6 py-3.5 flex items-center justify-between gap-4">
          <h1 className="text-xl font-extrabold text-[#0B1D39]">
            {activeTab === 'overview' && 'Admin Dashboard'}
            {activeTab === 'live' && 'Live Support Console'}
            {activeTab === 'users' && 'User Management'}
            {activeTab === 'history' && 'Support History'}
            {activeTab === 'settings' && 'Settings & APK Deployment'}
          </h1>

          <div className="flex items-center gap-3">
            <div className="hidden sm:flex items-center gap-2 text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded-full">
              <span
                className={`w-2 h-2 rounded-full ${
                  wsStatus === 'authenticated' ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
              <span>{wsStatus === 'authenticated' ? 'Admin Online' : 'Connecting'}</span>
            </div>
            <AgentAvatar size={36} />
          </div>
        </header>

        <main className="flex-1 p-5 lg:p-8 space-y-6 max-w-7xl w-full">
          {errorMsg && (
            <div className="p-4 rounded-xl border border-red-200 bg-red-50 text-red-900 text-sm flex items-center justify-between">
              <span>{errorMsg}</span>
              <button
                type="button"
                onClick={() => setErrorMsg(null)}
                className="text-xs font-semibold underline"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* TAB 1: ADMIN DASHBOARD OVERVIEW (Matches Mockup Screen 7) */}
          {activeTab === 'overview' && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
                {[
                  {
                    label: 'Total Users',
                    value: metrics.totalUsers,
                    Icon: Users,
                    iconBg: 'bg-blue-50 text-[#1652E5]',
                  },
                  {
                    label: 'Online Users',
                    value: metrics.onlineUsers,
                    Icon: UserCheck,
                    iconBg: 'bg-emerald-50 text-emerald-600',
                  },
                  {
                    label: 'Pending Requests',
                    value: metrics.pendingRequests,
                    Icon: Clock,
                    iconBg: 'bg-amber-50 text-amber-600',
                  },
                  {
                    label: 'Permission Granted',
                    value: metrics.permissionGrantedCount,
                    Icon: CheckCircle2,
                    iconBg: 'bg-violet-50 text-violet-600',
                  },
                  {
                    label: 'Completed',
                    value: metrics.completedSessions,
                    Icon: ShieldCheck,
                    iconBg: 'bg-sky-50 text-sky-600',
                  },
                ].map(({ label, value, Icon, iconBg }) => (
                  <div
                    key={label}
                    className="rounded-2xl bg-white border border-slate-200/80 p-5 shadow-xs flex flex-col items-center text-center"
                  >
                    <div
                      className={`w-10 h-10 rounded-full flex items-center justify-center ${iconBg}`}
                    >
                      <Icon className="w-5 h-5" />
                    </div>
                    <div className="mt-2.5 text-xs font-semibold text-slate-500">{label}</div>
                    <div className="mt-1 text-2xl font-extrabold font-mono tabular-nums text-[#0B1D39]">
                      {value}
                    </div>
                  </div>
                ))}
              </div>

              {/* Permission-Granted Users with Mobile Numbers */}
              <div className="rounded-3xl bg-white border border-slate-200/80 p-6 shadow-xs space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-lg font-extrabold text-[#0B1D39]">
                      Permission-Granted Users ({permissionGrantedRequests.length})
                    </h2>
                    <p className="text-xs text-slate-500">
                      Users who approved screen sharing — click Watch Screen to view live &amp; help (including background Android APK sessions).
                    </p>
                  </div>
                </div>

                {permissionGrantedRequests.length === 0 ? (
                  <div className="py-6 text-center text-sm text-slate-500 bg-[#F4F7FE] rounded-2xl">
                    No users have granted screen-sharing permission right now.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {permissionGrantedRequests.map((req) => {
                      const mobile =
                        userPrivateMap[req.userId]?.phoneNumber ||
                        req.userPhoneMasked ||
                        'Mobile not provided';
                      return (
                        <div
                          key={req.requestId}
                          className="rounded-2xl border border-slate-200 bg-[#F4F7FE] p-4 flex flex-col justify-between gap-3"
                        >
                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-bold text-[#0B1D39] truncate">
                                {req.userDisplayName}
                              </span>
                              <span
                                className={`text-[11px] font-bold px-2 py-0.5 rounded-full shrink-0 ${
                                  req.screenSharingActive
                                    ? 'bg-emerald-100 text-emerald-700'
                                    : 'bg-blue-100 text-[#1652E5]'
                                }`}
                              >
                                {req.screenSharingActive ? 'Screen Live' : 'Consent OK'}
                              </span>
                            </div>
                            <div className="text-xs font-mono tabular-nums font-bold text-[#1652E5]">
                              Mobile: {mobile}
                            </div>
                            <div className="text-xs text-slate-600 truncate">
                              {req.issueTitle} · {req.deviceType}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              setSelectedReqId(req.requestId);
                              setActiveTab('live');
                            }}
                            className="w-full min-h-[38px] rounded-xl bg-[#1652E5] hover:bg-[#1245C4] text-white text-xs font-bold transition-colors"
                          >
                            Watch Screen &amp; Help
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                {/* Live Support Spotlight Card */}
                <div className="lg:col-span-7 rounded-3xl bg-white border border-slate-200/80 p-6 shadow-xs space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-lg font-extrabold text-[#0B1D39]">Live Support</h2>
                    {spotlightRequest && (
                      <span className="text-xs font-semibold text-emerald-700 flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-emerald-500" />
                        {spotlightRequest.status === 'sharing_active'
                          ? 'Live'
                          : spotlightRequest.status.replace('_', ' ')}
                      </span>
                    )}
                  </div>

                  {!spotlightRequest ? (
                    <div className="py-12 text-center text-sm text-slate-500 bg-[#F4F7FE] rounded-2xl">
                      No active or pending support sessions right now.
                    </div>
                  ) : (
                    <>
                      <div className="text-xs sm:text-sm text-slate-600 space-y-0.5">
                        <div>
                          <span className="font-bold text-[#0B1D39]">User:</span>{' '}
                          {spotlightRequest.userDisplayName}{' '}
                          <span className="font-mono text-xs text-slate-400">
                            (ID: {spotlightRequest.userId.slice(0, 10)})
                          </span>
                        </div>
                        <div>
                          <span className="font-bold text-[#0B1D39]">Mobile:</span>{' '}
                          <span className="font-mono tabular-nums font-semibold text-[#1652E5]">
                            {userPrivateMap[spotlightRequest.userId]?.phoneNumber ||
                              spotlightRequest.userPhoneMasked ||
                              'Not provided'}
                          </span>
                        </div>
                        <div>
                          <span className="font-bold text-[#0B1D39]">Request Time:</span>{' '}
                          {formatTimestamp(spotlightRequest.createdAt)} ·{' '}
                          <span className="font-semibold text-[#1652E5]">
                            {spotlightRequest.issueTitle}
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-center">
                        <div className="sm:col-span-7 aspect-video rounded-2xl bg-[#071A46] overflow-hidden border border-slate-200 flex items-center justify-center">
                          {remoteStream && spotlightRequest.screenSharingActive ? (
                            <video
                              ref={spotlightVideoRef}
                              autoPlay
                              playsInline
                              className="w-full h-full object-contain"
                            />
                          ) : (
                            <div className="text-center px-4 text-slate-300 space-y-1.5">
                              <MonitorPlay className="w-8 h-8 mx-auto text-sky-400" />
                              <p className="text-xs font-semibold text-white">
                                {spotlightRequest.status === 'pending'
                                  ? 'Pending Admin Acceptance'
                                  : 'Awaiting Screen Permission'}
                              </p>
                            </div>
                          )}
                        </div>

                        <div className="sm:col-span-5 space-y-2.5">
                          {spotlightRequest.status === 'pending' ? (
                            <>
                              <button
                                type="button"
                                onClick={() => handleAccept(spotlightRequest)}
                                className="w-full min-h-[44px] rounded-xl bg-[#1652E5] hover:bg-[#1245C4] text-white text-sm font-bold transition-colors"
                              >
                                Accept Request
                              </button>
                              <button
                                type="button"
                                onClick={() => setRejectTargetId(spotlightRequest.requestId)}
                                className="w-full min-h-[44px] rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-sm font-bold transition-colors"
                              >
                                Reject
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedReqId(spotlightRequest.requestId);
                                  setActiveTab('live');
                                }}
                                className="w-full min-h-[44px] rounded-xl bg-[#1652E5] hover:bg-[#1245C4] text-white text-sm font-bold transition-colors"
                              >
                                View Screen
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedReqId(spotlightRequest.requestId);
                                  setActiveTab('live');
                                }}
                                className="w-full min-h-[44px] rounded-xl bg-[#EFF6FF] hover:bg-blue-100 text-[#1652E5] text-sm font-bold transition-colors"
                              >
                                Chat
                              </button>
                              <button
                                type="button"
                                onClick={() => handleAdminEndSession(spotlightRequest)}
                                className="w-full min-h-[44px] rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold transition-colors"
                              >
                                End Session
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </>
                  )}
                </div>

                {/* Recent Activity Card */}
                <div className="lg:col-span-5 rounded-3xl bg-white border border-slate-200/80 p-6 shadow-xs">
                  <h2 className="text-lg font-extrabold text-[#0B1D39] mb-4">Recent Activity</h2>
                  <div className="space-y-3">
                    {recentActivity.length === 0 ? (
                      <p className="text-sm text-slate-400 py-8 text-center">
                        No recent activity recorded yet.
                      </p>
                    ) : (
                      recentActivity.map((item) => (
                        <div
                          key={item.id}
                          className="p-3 rounded-2xl bg-[#F4F7FE] flex items-center gap-3"
                        >
                          <div
                            className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                              item.kind === 'completed'
                                ? 'bg-emerald-100 text-emerald-600'
                                : item.kind === 'user'
                                ? 'bg-amber-100 text-amber-600'
                                : 'bg-blue-100 text-[#1652E5]'
                            }`}
                          >
                            {item.kind === 'completed' ? (
                              <CheckCircle2 className="w-4 h-4" />
                            ) : item.kind === 'user' ? (
                              <UserCheck className="w-4 h-4" />
                            ) : (
                              <ShieldCheck className="w-4 h-4" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-[#0B1D39] truncate">{item.title}</p>
                            <p className="text-xs text-slate-500 truncate">{item.subtitle}</p>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </>
          )}

          {/* TAB 2: LIVE SUPPORT CONSOLE */}
          {activeTab === 'live' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-3 rounded-3xl bg-white border border-slate-200/80 overflow-hidden flex flex-col max-h-[680px] shadow-xs">
                <div className="px-4 py-3.5 border-b border-slate-200 font-extrabold text-sm text-[#0B1D39]">
                  Support Queue
                </div>
                <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
                  {allRequests.slice(0, 30).map((req) => {
                    const selected = req.requestId === selectedReqId;
                    const mobile =
                      userPrivateMap[req.userId]?.phoneNumber || req.userPhoneMasked || '';
                    return (
                      <button
                        key={req.requestId}
                        type="button"
                        onClick={() => setSelectedReqId(req.requestId)}
                        className={`w-full text-left p-4 hover:bg-slate-50 transition-colors ${
                          selected ? 'bg-blue-50' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-bold text-[#0B1D39] truncate">
                            {req.userDisplayName}
                          </span>
                          <span
                            className={`text-[11px] font-mono shrink-0 ${
                              req.screenSharingActive
                                ? 'text-emerald-700 font-bold'
                                : 'text-[#1652E5]'
                            }`}
                          >
                            {req.screenSharingActive
                              ? 'LIVE'
                              : req.consentGranted
                              ? 'CONSENT OK'
                              : req.status.replace('_', ' ')}
                          </span>
                        </div>
                        {mobile && (
                          <p className="text-xs font-mono tabular-nums text-[#1652E5] mt-0.5">
                            {mobile}
                          </p>
                        )}
                        <p className="text-xs text-slate-600 truncate mt-1">{req.issueTitle}</p>
                        <p className="text-[11px] text-slate-400 mt-1 font-mono">
                          {formatTimestamp(req.createdAt)}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="lg:col-span-5 space-y-4">
                {!selectedRequest ? (
                  <div className="rounded-3xl bg-white border border-slate-200/80 p-10 text-center text-slate-500 text-sm">
                    Select a support request from the queue to review or view live screen sharing.
                  </div>
                ) : (
                  <div className="rounded-3xl bg-white border border-slate-200/80 p-5 shadow-xs space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="text-xs font-mono text-slate-400">
                          User ID: {selectedRequest.userId}
                        </div>
                        <h3 className="text-lg font-extrabold text-[#0B1D39] mt-0.5">
                          {selectedRequest.userDisplayName}
                        </h3>
                        <p className="text-xs font-mono tabular-nums font-bold text-[#1652E5] mt-0.5">
                          Mobile:{' '}
                          {userPrivateMap[selectedRequest.userId]?.phoneNumber ||
                            selectedRequest.userPhoneMasked ||
                            'Not provided'}
                        </p>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {selectedRequest.issueTitle} · {formatTimestamp(selectedRequest.createdAt)}
                        </p>
                      </div>
                      <div className="text-right">
                        <div className="text-[11px] text-slate-500">Duration</div>
                        <div className="text-lg font-mono tabular-nums font-extrabold text-[#0B1D39]">
                          {formatDuration(sessionElapsedSec)}
                        </div>
                      </div>
                    </div>

                    {selectedRequest.status === 'pending' && (
                      <div className="p-4 rounded-2xl bg-blue-50 border border-blue-200 flex flex-wrap items-center justify-between gap-3">
                        <span className="text-xs text-[#0B1D39] font-semibold">
                          Accept this request to establish WebRTC signaling and chat.
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleAccept(selectedRequest)}
                            className="min-h-[40px] px-4 rounded-xl bg-[#1652E5] text-white text-xs font-bold flex items-center gap-1"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Accept
                          </button>
                          <button
                            type="button"
                            onClick={() => setRejectTargetId(selectedRequest.requestId)}
                            className="min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-bold flex items-center gap-1"
                          >
                            <X className="w-3.5 h-3.5" />
                            Reject
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="rounded-2xl bg-[#071A46] overflow-hidden border border-slate-200">
                      <div className="aspect-video bg-black flex items-center justify-center relative">
                        {remoteStream && selectedRequest.screenSharingActive ? (
                          <video
                            ref={remoteVideoRef}
                            autoPlay
                            playsInline
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <div className="text-center px-6 text-slate-300 space-y-2">
                            <MonitorPlay className="w-10 h-10 mx-auto text-sky-400" />
                            <p className="text-sm font-bold text-white">
                              {selectedRequest.screenSharingActive
                                ? 'Connecting WebRTC Video Stream...'
                                : selectedRequest.status === 'accepted'
                                ? 'Waiting for User Screen-Capture Permission'
                                : `Session ${selectedRequest.status}`}
                            </p>
                            <p className="text-xs text-slate-400 max-w-xs mx-auto">
                              Video appears only after the user explicitly approves their
                              device&apos;s screen-capture permission dialog.
                            </p>
                          </div>
                        )}
                      </div>
                      <div className="px-4 py-2.5 bg-[#071A46] text-xs font-mono text-slate-300 flex flex-wrap items-center justify-between gap-2">
                        <span>ICE: {streamStats.iceState}</span>
                        <span>
                          {streamStats.resolution} · {streamStats.fps} fps ·{' '}
                          {streamStats.bitrateKbps} kbps
                        </span>
                      </div>
                    </div>

                    {(selectedRequest.status === 'accepted' ||
                      selectedRequest.status === 'sharing_active') && (
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          onClick={handleToggleAdminVoice}
                          className="min-h-[44px] px-4 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-bold text-[#0B1D39] flex items-center gap-2"
                        >
                          {!voiceEnabled ? (
                            <>
                              <PhoneCall className="w-4 h-4 text-[#1652E5]" />
                              <span>Join Voice Audio</span>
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

                        <button
                          type="button"
                          onClick={() => handleAdminEndSession(selectedRequest)}
                          className="min-h-[44px] px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold flex items-center gap-2 ml-auto"
                        >
                          <Square className="w-3.5 h-3.5 fill-current" />
                          <span>End Session</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="lg:col-span-4 rounded-3xl bg-white border border-slate-200/80 shadow-xs overflow-hidden flex flex-col h-[600px]">
                <div className="px-4 py-3.5 bg-[#0F4AC8] text-white">
                  <div className="text-sm font-bold">Session Chat</div>
                  <div className="text-xs text-blue-100">
                    {selectedRequest ? selectedRequest.userDisplayName : 'No session selected'}
                  </div>
                </div>
                <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-[#F4F7FE]">
                  {messages.map((m) => {
                    const isAdminMsg = m.senderRole === 'admin';
                    return (
                      <div
                        key={m.messageId}
                        className={`flex flex-col ${isAdminMsg ? 'items-end' : 'items-start'}`}
                      >
                        <span className="text-[11px] text-slate-400 mb-1">
                          {m.senderName} · {formatTimestamp(m.createdAt)}
                        </span>
                        <div
                          className={`max-w-[85%] px-3.5 py-2.5 rounded-2xl text-sm ${
                            isAdminMsg
                              ? 'bg-[#1652E5] text-white'
                              : 'bg-white border border-slate-200 text-[#0B1D39]'
                          }`}
                        >
                          {m.text}
                        </div>
                      </div>
                    );
                  })}
                  <div ref={chatEndRef} />
                </div>
                <form
                  onSubmit={handleSendChat}
                  className="p-3 border-t border-slate-200 flex items-center gap-2"
                >
                  <input
                    type="text"
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    disabled={
                      !selectedRequest ||
                      selectedRequest.status === 'completed' ||
                      selectedRequest.status === 'cancelled' ||
                      selectedRequest.status === 'rejected'
                    }
                    placeholder="Guide the user..."
                    className="flex-1 min-h-[44px] px-4 rounded-full bg-[#F4F7FE] border border-slate-200 text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
                  />
                  <button
                    type="submit"
                    disabled={!selectedRequest || !chatInput.trim() || sendingChat}
                    className="min-h-[44px] min-w-[44px] rounded-full bg-[#1652E5] hover:bg-[#1245C4] disabled:opacity-50 text-white flex items-center justify-center"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </form>
              </div>
            </div>
          )}

          {/* TAB 3: USER MANAGEMENT */}
          {activeTab === 'users' && (
            <div className="rounded-3xl bg-white border border-slate-200/80 shadow-xs overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
                <h2 className="text-base font-extrabold text-[#0B1D39]">
                  Registered Users ({filteredUsers.length})
                </h2>
                <div className="relative w-full sm:w-72">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder="Search name, phone, email, UID..."
                    className="w-full min-h-[40px] pl-9 pr-3 rounded-xl bg-[#F4F7FE] border border-slate-200 text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
                  />
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="px-6 py-3 font-semibold">User</th>
                      <th className="px-6 py-3 font-semibold">Contact (PII)</th>
                      <th className="px-6 py-3 font-semibold">Platform</th>
                      <th className="px-6 py-3 font-semibold">Status</th>
                      <th className="px-6 py-3 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredUsers.map((u) => {
                      const priv = userPrivateMap[u.uid];
                      const isOnline = u.isOnline || wsOnlineUids.includes(u.uid);
                      const hasAdminDoc = adminUsers.some((a) => a.uid === u.uid);
                      return (
                        <tr key={u.uid} className="hover:bg-slate-50/70">
                          <td className="px-6 py-3.5">
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-[#0B1D39]">{u.displayName}</span>
                              {hasAdminDoc && (
                                <span className="px-2 py-0.5 rounded-full bg-blue-100 text-[#1652E5] text-[10px] font-bold">
                                  Admin
                                </span>
                              )}
                            </div>
                            <div className="text-xs font-mono text-slate-400">{u.uid}</div>
                          </td>
                          <td className="px-6 py-3.5 text-xs text-slate-600 font-mono">
                            <div className="font-semibold text-[#0B1D39]">
                              {priv?.phoneNumber || '—'}
                            </div>
                            <div className="text-slate-400 font-sans">{priv?.email || '—'}</div>
                          </td>
                          <td className="px-6 py-3.5 text-xs text-slate-600">
                            {u.devicePlatform}
                          </td>
                          <td className="px-6 py-3.5 text-xs">
                            {u.isBlocked ? (
                              <span className="font-bold text-red-600">Blocked</span>
                            ) : isOnline ? (
                              <span className="font-bold text-emerald-700">Online</span>
                            ) : (
                              <span className="text-slate-500">Offline</span>
                            )}
                          </td>
                          <td className="px-6 py-3.5 text-right space-x-2 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => handleToggleAdminRole(u)}
                              className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1 ${
                                hasAdminDoc
                                  ? 'border border-amber-200 text-amber-800 hover:bg-amber-50'
                                  : 'border border-blue-200 text-[#1652E5] hover:bg-blue-50'
                              }`}
                            >
                              <ShieldCheck className="w-3 h-3" />
                              {hasAdminDoc ? 'Remove Admin' : 'Make Admin'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setHistoryUserUid(u.uid)}
                              className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-100"
                            >
                              History
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setResetTargetUser(u);
                                setResetPasswordInput('');
                              }}
                              className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-100 inline-flex items-center gap-1"
                            >
                              <KeyRound className="w-3 h-3" />
                              Reset Pass
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleBlock(u)}
                              className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1 ${
                                u.isBlocked
                                  ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                  : 'border border-red-200 text-red-700 hover:bg-red-50'
                              }`}
                            >
                              <Ban className="w-3 h-3" />
                              {u.isBlocked ? 'Unblock' : 'Block'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 4: SUPPORT HISTORY */}
          {activeTab === 'history' && (
            <div className="rounded-3xl bg-white border border-slate-200/80 shadow-xs overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-base font-extrabold text-[#0B1D39]">
                  Support Requests ({filteredRequests.length})
                </h2>
                <div className="flex items-center gap-1 p-1 bg-[#F4F7FE] rounded-xl">
                  {(['all', 'pending', 'active', 'completed', 'rejected'] as const).map(
                    (tab) => (
                      <button
                        key={tab}
                        type="button"
                        onClick={() => setRequestFilter(tab)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold capitalize transition-colors ${
                          requestFilter === tab
                            ? 'bg-[#1652E5] text-white'
                            : 'text-slate-600 hover:text-[#0B1D39]'
                        }`}
                      >
                        {tab}
                      </button>
                    )
                  )}
                </div>
              </div>
              <div className="divide-y divide-slate-100">
                {filteredRequests.map((req) => (
                  <div
                    key={req.requestId}
                    className="px-6 py-4 flex flex-wrap items-center justify-between gap-4 text-sm"
                  >
                    <div>
                      <span className="font-bold text-[#0B1D39]">{req.issueTitle}</span>
                      <span className="text-xs text-slate-500 ml-2">
                        by {req.userDisplayName} · {formatTimestamp(req.createdAt)} ·{' '}
                        <span className="font-mono tabular-nums">
                          {formatDuration(req.durationSeconds)}
                        </span>
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedReqId(req.requestId);
                        setActiveTab('live');
                      }}
                      className="px-3.5 py-1.5 rounded-xl bg-[#EFF6FF] text-[#1652E5] text-xs font-bold hover:bg-blue-100"
                    >
                      Open ({req.status.replace('_', ' ')})
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 5: SETTINGS & APK DEPLOYMENT */}
          {activeTab === 'settings' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="rounded-3xl bg-white border border-slate-200/80 p-6 shadow-xs space-y-3">
                <div className="flex items-center gap-2 text-[#0B1D39]">
                  <Smartphone className="w-5 h-5 text-[#1652E5]" />
                  <h2 className="text-lg font-extrabold">Android Native APK Integration</h2>
                </div>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Native Android Kotlin files are in{' '}
                  <code className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">
                    /android
                  </code>
                  :
                </p>
                <ul className="text-sm text-slate-600 space-y-1.5 list-disc list-inside">
                  <li>
                    <code className="font-mono text-xs">MainActivity.kt</code>: WebView +{' '}
                    <code className="font-mono text-xs">@JavascriptInterface AndroidScreenShare</code>{' '}
                    + official{' '}
                    <code className="font-mono text-xs">
                      MediaProjectionManager.createScreenCaptureIntent()
                    </code>
                    .
                  </li>
                  <li>
                    <code className="font-mono text-xs">ScreenCaptureForegroundService.kt</code>:
                    Android 14+ <code className="font-mono text-xs">mediaProjection</code>{' '}
                    foreground service with persistent notification and Stop action.
                  </li>
                  <li>
                    <code className="font-mono text-xs">WebRtcClient.kt</code> &amp;{' '}
                    <code className="font-mono text-xs">SignalingClient.kt</code>: Native{' '}
                    <code className="font-mono text-xs">ScreenCapturerAndroid</code> + OkHttp
                    WebSocket client connecting to <code className="font-mono text-xs">/ws</code>.
                  </li>
                </ul>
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

              <div className="rounded-3xl bg-white border border-slate-200/80 p-6 shadow-xs space-y-3">
                <div className="flex items-center gap-2 text-[#0B1D39]">
                  <ShieldCheck className="w-5 h-5 text-[#1652E5]" />
                  <h2 className="text-lg font-extrabold">Firebase &amp; Production Deployment</h2>
                </div>
                <ul className="text-sm text-slate-600 space-y-2 list-disc list-inside">
                  <li>
                    <strong>Mobile/Password Auth</strong>: Direct Mobile Number + Password + Confirm
                    Password registration and login is active with server-side salted scrypt
                    hashing and real-time admin sync.
                  </li>
                  <li>
                    <strong>TURN Server</strong>: Set{' '}
                    <code className="font-mono text-xs">TURN_URL</code>,{' '}
                    <code className="font-mono text-xs">TURN_USERNAME</code>, and{' '}
                    <code className="font-mono text-xs">TURN_CREDENTIAL</code> in Secrets for
                    strict cellular NAT traversal.
                  </li>
                  <li>
                    <strong>APK Build</strong>: Add{' '}
                    <code className="font-mono text-xs">google-services.json</code> to{' '}
                    <code className="font-mono text-xs">/android/app/</code>, set{' '}
                    <code className="font-mono text-xs">APP_BASE_URL</code>, and run{' '}
                    <code className="font-mono text-xs">./gradlew assembleRelease</code>.
                  </li>
                </ul>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Reject Request Modal */}
      {rejectTargetId && (
        <div className="fixed inset-0 z-50 bg-[#0B1D39]/50 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmReject}
            className="bg-white rounded-3xl max-w-md w-full p-6 border border-slate-200 space-y-4"
          >
            <h3 className="text-lg font-extrabold text-[#0B1D39]">Reject Support Request</h3>
            <p className="text-sm text-slate-600">
              Provide an optional reason visible to the user in their support history.
            </p>
            <input
              type="text"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="e.g. Duplicate request or outside support hours"
              maxLength={300}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectTargetId(null)}
                className="min-h-[42px] px-4 rounded-xl border border-slate-200 text-xs font-bold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[42px] px-4 rounded-xl bg-red-600 text-white text-xs font-bold"
              >
                Confirm Reject
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Admin Reset User Password Modal */}
      {resetTargetUser && (
        <div className="fixed inset-0 z-50 bg-[#0B1D39]/50 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmResetPassword}
            className="bg-white rounded-3xl max-w-md w-full p-6 border border-slate-200 space-y-4"
          >
            <h3 className="text-lg font-extrabold text-[#0B1D39]">Reset User Password</h3>
            <p className="text-sm text-slate-600">
              Set a new temporary password for{' '}
              <span className="font-bold text-[#0B1D39]">{resetTargetUser.displayName}</span> (
              <span className="font-mono">
                {userPrivateMap[resetTargetUser.uid]?.phoneNumber || resetTargetUser.uid}
              </span>
              ).
            </p>
            <input
              type="password"
              value={resetPasswordInput}
              onChange={(e) => setResetPasswordInput(e.target.value)}
              placeholder="New password (min 6 characters)"
              minLength={6}
              required
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setResetTargetUser(null);
                  setResetPasswordInput('');
                }}
                className="min-h-[42px] px-4 rounded-xl border border-slate-200 text-xs font-bold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[42px] px-4 rounded-xl bg-[#1652E5] text-white text-xs font-bold"
              >
                Update Password
              </button>
            </div>
          </form>
        </div>
      )}

      {/* User Support History Modal */}
      {historyUserUid && (
        <div className="fixed inset-0 z-50 bg-[#0B1D39]/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 border border-slate-200 max-h-[80vh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <h3 className="text-base font-extrabold text-[#0B1D39]">User Support History</h3>
              <button
                type="button"
                onClick={() => setHistoryUserUid(null)}
                className="text-xs font-bold text-slate-500 hover:text-[#0B1D39]"
              >
                Close
              </button>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 mt-2">
              {allRequests.filter((r) => r.userId === historyUserUid).length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-500">
                  <Clock className="w-6 h-6 mx-auto mb-2 text-slate-300" />
                  No sessions found for this user.
                </div>
              ) : (
                allRequests
                  .filter((r) => r.userId === historyUserUid)
                  .map((r) => (
                    <div key={r.requestId} className="py-3 text-sm">
                      <div className="font-bold text-[#0B1D39]">{r.issueTitle}</div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        {formatTimestamp(r.createdAt)} · {r.status} ·{' '}
                        <span className="font-mono tabular-nums">
                          {formatDuration(r.durationSeconds)}
                        </span>
                      </div>
                    </div>
                  ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
