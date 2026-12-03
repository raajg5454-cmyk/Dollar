import React, { useEffect, useState } from 'react';
import { GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import {
  Lock,
  Phone,
  ShieldCheck,
  AlertCircle,
  Eye,
  EyeOff,
  ExternalLink,
} from 'lucide-react';
import { auth } from '../firebase';
import {
  fetchBootstrapStatus,
  loginWithMobile,
  PreviewSessionError,
  registerWithMobile,
  setupFirstAdminWithMobile,
  syncFirebaseUserToBackend,
} from '../services/dataService';
import { normalizePhoneDigits } from '../types';
import { SupportMascotIllustration } from './BrandLogo';
import { PWAInstallButton } from './PWAInstallButton';
import { AndroidApkTopBanner } from './AndroidApkTopBanner';

type AuthMode = 'login' | 'register' | 'setup_admin' | 'forgot';

export function AuthScreen() {
  const [mode, setMode] = useState<AuthMode>('login');
  const [hasAdmin, setHasAdmin] = useState<boolean>(true);
  const [phoneNumber, setPhoneNumber] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [showOpenTabCta, setShowOpenTabCta] = useState(false);

  const isNativeWebView =
    typeof window !== 'undefined' && Boolean(window.AndroidScreenShare);

  const isInsideIframe = (() => {
    try {
      return typeof window !== 'undefined' && window.self !== window.top;
    } catch {
      return true;
    }
  })();

  useEffect(() => {
    let active = true;
    fetchBootstrapStatus()
      .then((res) => {
        if (active) setHasAdmin(Boolean(res.hasAdmin));
      })
      .catch((err) => {
        if (active && isInsideIframe && err instanceof PreviewSessionError) {
          setShowOpenTabCta(true);
        }
      });
    return () => {
      active = false;
    };
  }, [isInsideIframe]);

  const handleGoogleSignIn = async () => {
    setError(null);
    setNotice(null);
    if (isNativeWebView) {
      setError(
        'Inside the Android app, please register or login directly using your Mobile Number and Password above.'
      );
      return;
    }
    setLoading(true);
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const cred = await signInWithPopup(auth, provider);
      await syncFirebaseUserToBackend(cred.user);
    } catch (err) {
      const code = (err as { code?: string }).code || '';
      if (code === 'auth/popup-blocked' || code === 'auth/popup-closed-by-user') {
        setError(
          'Google popup was blocked or closed. You can sign in instantly with your Mobile Number and Password above.'
        );
      } else {
        setError(
          'Google sign-in is unavailable in this browser view. Please use Mobile Number & Password above.'
        );
      }
    } finally {
      setLoading(false);
    }
  };

  const handleMobileSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (mode === 'forgot') {
      setNotice(
        'Please contact your Support Administrator with your registered mobile number to reset your password safely from the Admin Console.'
      );
      return;
    }

    const cleanDigits = normalizePhoneDigits(phoneNumber);
    if (cleanDigits.length < 7 || cleanDigits.length > 15) {
      setError('Please enter a valid mobile number (7 to 15 digits).');
      return;
    }

    if (mode === 'register' || mode === 'setup_admin') {
      if (password.length < 6) {
        setError('Password must be at least 6 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Password and Confirm Password do not match.');
        return;
      }

      setLoading(true);
      try {
        if (mode === 'setup_admin') {
          await setupFirstAdminWithMobile({
            phoneNumber: phoneNumber.trim(),
            password,
            confirmPassword,
          });
          window.location.hash = '#/admin';
        } else {
          await registerWithMobile({
            phoneNumber: phoneNumber.trim(),
            password,
            confirmPassword,
          });
        }
      } catch (err) {
        if (err instanceof PreviewSessionError && isInsideIframe) {
          setShowOpenTabCta(true);
        }
        setError(err instanceof Error ? err.message : 'Registration failed.');
      } finally {
        setLoading(false);
      }
      return;
    }

    if (mode === 'login') {
      if (!password) {
        setError('Please enter your password.');
        return;
      }
      setLoading(true);
      try {
        const session = await loginWithMobile({
          phoneNumber: phoneNumber.trim(),
          password,
        });
        if (session.sessionUser.isAdmin) {
          window.location.hash = '#/admin';
        }
      } catch (err) {
        if (err instanceof PreviewSessionError && isInsideIframe) {
          setShowOpenTabCta(true);
        }
        setError(err instanceof Error ? err.message : 'Invalid mobile number or password.');
      } finally {
        setLoading(false);
      }
    }
  };

  return (
    <div className="min-h-screen bg-[#F4F7FE] relative flex flex-col overflow-hidden">
      <AndroidApkTopBanner />

      {/* Soft Royal-Blue Bottom Wave Backdrop */}
      <svg
        className="fixed bottom-0 left-0 right-0 w-full h-36 pointer-events-none"
        viewBox="0 0 1440 220"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path
          d="M0,120 C360,210 760,40 1120,130 C1280,170 1380,145 1440,120 L1440,220 L0,220 Z"
          fill="#DBEAFE"
        />
        <path
          d="M0,165 C420,95 860,225 1440,145 L1440,220 L0,220 Z"
          fill="#1652E5"
        />
      </svg>

      <div className="relative z-10 flex-1 flex items-center justify-center p-4 sm:p-8">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Desktop Brand & Trust Panel */}
          <div className="hidden lg:flex lg:col-span-5 rounded-3xl bg-gradient-to-br from-[#0B2A7A] via-[#103BA6] to-[#1652E5] text-white p-10 flex-col justify-between shadow-lg">
            <div>
              <div className="inline-flex items-center gap-2 text-xs font-semibold text-sky-200">
                <ShieldCheck className="w-4 h-4 text-emerald-300" />
                <span>Permission-First Support</span>
              </div>
              <h1 className="mt-4 text-3xl font-extrabold tracking-tight leading-tight">
                Remote Help Support
              </h1>
              <p className="mt-3 text-sm text-blue-100 leading-relaxed">
                Connect with an authorized support specialist, share your screen only after approving
                your system permission prompt, and resolve issues faster.
              </p>
            </div>

            <div className="space-y-3 text-xs text-blue-100 border-t border-white/15 pt-6">
              <p>• Official Android MediaProjection &amp; visible foreground notification</p>
              <p>• Encrypted WebRTC video &amp; voice communication</p>
              <p>• Zero silent recording — stop sharing with one tap anytime</p>
            </div>
          </div>

          {/* Auth Card */}
          <div className="lg:col-span-7 bg-white rounded-3xl border border-slate-200/80 shadow-sm p-6 sm:p-10 flex flex-col justify-center">
            <div className="flex flex-col items-center text-center">
              <SupportMascotIllustration size={84} />
              <h2 className="mt-3 text-2xl font-extrabold text-[#0B1D39]">
                Remote Help Support
              </h2>
              <p className="mt-1 text-xs sm:text-sm text-slate-500">
                Your Trusted Support Partner
              </p>
            </div>

            {/* Login / Register Segmented Toggle */}
            <div className="mt-6 grid grid-cols-2 gap-2.5 max-w-sm w-full mx-auto">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                  setNotice(null);
                }}
                className={`min-h-[44px] rounded-xl text-sm font-semibold transition-all whitespace-nowrap ${
                  mode === 'login'
                    ? 'bg-[#1652E5] text-white shadow-sm'
                    : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                Login
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                  setNotice(null);
                }}
                className={`min-h-[44px] rounded-xl text-sm font-semibold transition-all whitespace-nowrap ${
                  mode === 'register'
                    ? 'bg-[#1652E5] text-white shadow-sm'
                    : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                Register
              </button>
            </div>

            {mode === 'setup_admin' && (
              <div className="mt-4 p-3 rounded-xl border border-blue-200 bg-blue-50 text-[#0B1D39] text-xs max-w-sm w-full mx-auto text-center font-medium">
                One-Time Setup: Create your primary Administrator account with Mobile Number &amp;
                Password.
              </div>
            )}

            {error && (
              <div className="mt-5 p-3.5 rounded-xl border border-red-200 bg-red-50 text-red-800 text-xs sm:text-sm max-w-sm w-full mx-auto space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                  <span>{error}</span>
                </div>
                {showOpenTabCta && (
                  <a
                    href={typeof window !== 'undefined' ? window.location.href : '/'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full min-h-[40px] px-3 rounded-lg bg-[#1652E5] hover:bg-[#1245C4] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-xs"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Open App in New Tab</span>
                  </a>
                )}
              </div>
            )}

            {!error && showOpenTabCta && isInsideIframe && (
              <div className="mt-5 p-3.5 rounded-xl border border-amber-200 bg-amber-50 text-amber-900 text-xs max-w-sm w-full mx-auto space-y-2">
                <p>
                  Mobile Preview iframe me browser cookies block ho rahe hain. Register/Login karne ke liye app ko direct tab me kholein:
                </p>
                <a
                  href={typeof window !== 'undefined' ? window.location.href : '/'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full min-h-[40px] px-3 rounded-lg bg-[#1652E5] hover:bg-[#1245C4] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-xs"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Open App in New Tab</span>
                </a>
              </div>
            )}

            {notice && (
              <div className="mt-5 p-3.5 rounded-xl border border-sky-200 bg-sky-50 text-[#0B1D39] text-xs sm:text-sm max-w-sm w-full mx-auto">
                {notice}
              </div>
            )}

            <form onSubmit={handleMobileSubmit} className="mt-5 space-y-3.5 max-w-sm w-full mx-auto">
              <div className="relative">
                <Phone className="w-4 h-4 text-[#0B1D39] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="tel"
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  placeholder="Mobile Number"
                  maxLength={24}
                  required={mode !== 'forgot'}
                  className="w-full min-h-[48px] pl-10 pr-4 rounded-xl bg-[#F4F7FE] border border-slate-200 text-sm text-[#0B1D39] font-mono tabular-nums placeholder:font-sans placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
                />
              </div>

              {mode !== 'forgot' && (
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#0B1D39] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Password"
                    required
                    className="w-full min-h-[48px] pl-10 pr-11 rounded-xl bg-[#F4F7FE] border border-slate-200 text-sm text-[#0B1D39] placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-9 h-9 flex items-center justify-center text-slate-500 hover:text-[#0B1D39]"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              )}

              {(mode === 'register' || mode === 'setup_admin') && (
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#0B1D39] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Confirm Password"
                    required
                    className="w-full min-h-[48px] pl-10 pr-4 rounded-xl bg-[#F4F7FE] border border-slate-200 text-sm text-[#0B1D39] placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
                  />
                </div>
              )}

              {mode === 'login' && (
                <div className="flex items-center justify-between gap-2">
                  {!hasAdmin ? (
                    <button
                      type="button"
                      onClick={() => {
                        setMode('setup_admin');
                        setError(null);
                        setNotice(null);
                      }}
                      className="text-xs font-semibold text-emerald-700 hover:underline"
                    >
                      Setup First Admin
                    </button>
                  ) : (
                    <span />
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMode('forgot');
                      setError(null);
                      setNotice(null);
                    }}
                    className="text-xs font-semibold text-[#1652E5] hover:underline"
                  >
                    Forgot Password?
                  </button>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[48px] rounded-xl bg-gradient-to-r from-[#1652E5] to-[#0F4AC8] hover:from-[#1245C4] hover:to-[#0B3AA0] disabled:opacity-60 text-white text-sm font-semibold shadow-sm transition-all whitespace-nowrap"
              >
                {loading
                  ? 'Please wait...'
                  : mode === 'login'
                  ? 'Login'
                  : mode === 'register'
                  ? 'Create Account'
                  : mode === 'setup_admin'
                  ? 'Create Admin Account'
                  : 'Request Password Reset Help'}
              </button>

              {(mode === 'forgot' || mode === 'setup_admin') && (
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                    setNotice(null);
                  }}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Back to Login
                </button>
              )}
            </form>

            {!isNativeWebView && (
              <>
                <div className="my-5 flex items-center gap-3 max-w-sm w-full mx-auto">
                  <div className="h-px flex-1 bg-slate-200" />
                  <span className="text-xs font-medium text-slate-400">OR</span>
                  <div className="h-px flex-1 bg-slate-200" />
                </div>

                <button
                  type="button"
                  disabled={loading}
                  onClick={handleGoogleSignIn}
                  className="max-w-sm w-full mx-auto min-h-[48px] rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-[#0B1D39] text-sm font-semibold transition-colors flex items-center justify-center gap-2.5 shadow-xs whitespace-nowrap"
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                    />
                  </svg>
                  <span>Continue with Google</span>
                </button>
              </>
            )}

            <div className="mt-6 flex items-center justify-center gap-1.5 text-xs text-slate-500">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              <span>Secure &amp; Trusted Support</span>
            </div>

            <div className="mt-5 max-w-sm w-full mx-auto">
              <PWAInstallButton variant="card" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
