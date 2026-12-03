import React, { useState } from 'react';
import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  updateProfile,
} from 'firebase/auth';
import {
  Lock,
  Mail,
  User as UserIcon,
  ShieldCheck,
  AlertCircle,
  Eye,
  EyeOff,
} from 'lucide-react';
import { auth } from '../firebase';
import { ensureUserProfile } from '../services/firestoreService';
import { normalizePhoneToAuthEmail } from '../types';
import { SupportMascotIllustration } from './BrandLogo';
import { PWAInstallButton } from './PWAInstallButton';
import { AndroidApkTopBanner } from './AndroidApkTopBanner';

type AuthMode = 'login' | 'register' | 'forgot';

export function AuthScreen() {
  const [mode, setMode] = useState<AuthMode>('login');
  const [displayName, setDisplayName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleGoogleSignIn = async () => {
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const provider = new GoogleAuthProvider();
      await signInWithPopup(auth, provider);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in failed.';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleMobileSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    const cleanDigits = phoneNumber.replace(/[^\d+]/g, '');
    if (mode !== 'forgot' && cleanDigits.length < 7) {
      setError('Please enter a valid mobile number (at least 7 digits).');
      return;
    }

    const mappedEmail = normalizePhoneToAuthEmail(cleanDigits);

    if (mode === 'register') {
      if (!displayName.trim()) {
        setError('Please enter your full name.');
        return;
      }
      if (password.length < 6) {
        setError('Password must be at least 6 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }

      setLoading(true);
      try {
        const cred = await createUserWithEmailAndPassword(auth, mappedEmail, password);
        await updateProfile(cred.user, { displayName: displayName.trim() });
        await ensureUserProfile(cred.user, {
          displayName: displayName.trim(),
          phoneNumber: cleanDigits,
          email: recoveryEmail.trim(),
        });
      } catch (err) {
        const code = (err as { code?: string }).code || '';
        if (code === 'auth/operation-not-allowed') {
          setError(
            'Mobile/Password cloud sign-in requires enabling Email/Password in Firebase Console (Authentication -> Sign-in method -> Email/Password -> Enable). You can also sign in right now with Continue with Google below.'
          );
        } else if (code === 'auth/email-already-in-use') {
          setError('An account with this mobile number already exists. Please sign in.');
        } else {
          setError(err instanceof Error ? err.message : 'Registration failed.');
        }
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
        const cred = await signInWithEmailAndPassword(auth, mappedEmail, password);
        await ensureUserProfile(cred.user, { phoneNumber: cleanDigits });
      } catch (err) {
        const code = (err as { code?: string }).code || '';
        if (code === 'auth/operation-not-allowed') {
          setError(
            'Mobile/Password cloud sign-in requires enabling Email/Password in Firebase Console (Authentication -> Sign-in method -> Email/Password -> Enable). Use Continue with Google below for instant login.'
          );
        } else if (
          code === 'auth/invalid-credential' ||
          code === 'auth/wrong-password' ||
          code === 'auth/user-not-found'
        ) {
          setError('Invalid mobile number or password.');
        } else {
          setError(err instanceof Error ? err.message : 'Sign-in failed.');
        }
      } finally {
        setLoading(false);
      }
      return;
    }

    if (mode === 'forgot') {
      const targetEmail = recoveryEmail.trim() || (cleanDigits.length >= 7 ? mappedEmail : '');
      if (!targetEmail) {
        setError('Enter your registered email address or mobile number to reset your password.');
        return;
      }
      setLoading(true);
      try {
        await sendPasswordResetEmail(auth, targetEmail);
        setNotice(
          'If an account matches this identifier, a password reset link has been sent to the associated email.'
        );
      } catch (err) {
        const code = (err as { code?: string }).code || '';
        if (code === 'auth/operation-not-allowed') {
          setError('Enable Email/Password in Firebase Console to use password reset emails.');
        } else {
          setError(err instanceof Error ? err.message : 'Could not send reset email.');
        }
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

          {error && (
            <div className="mt-5 p-3.5 rounded-xl border border-red-200 bg-red-50 text-red-800 text-xs sm:text-sm space-y-2 max-w-sm w-full mx-auto">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                <span>{error}</span>
              </div>
              {error.includes('Firebase Console') && (
                <a
                  href="https://console.firebase.google.com/project/ringed-coda-wv0ns/authentication/providers"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-block text-xs font-bold text-[#1652E5] underline"
                >
                  Open Firebase Auth Providers &rarr;
                </a>
              )}
            </div>
          )}

          {notice && (
            <div className="mt-5 p-3.5 rounded-xl border border-sky-200 bg-sky-50 text-[#0B1D39] text-xs sm:text-sm max-w-sm w-full mx-auto">
              {notice}
            </div>
          )}

          <form onSubmit={handleMobileSubmit} className="mt-5 space-y-3.5 max-w-sm w-full mx-auto">
            {mode === 'register' && (
              <div className="relative">
                <UserIcon className="w-4 h-4 text-[#1652E5] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Full Name"
                  maxLength={80}
                  className="w-full min-h-[48px] pl-10 pr-4 rounded-xl bg-[#F4F7FE] border border-slate-200 text-sm text-[#0B1D39] placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
                />
              </div>
            )}

            <div className="relative">
              <UserIcon className="w-4 h-4 text-[#0B1D39] absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="tel"
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value)}
                placeholder="Mobile Number"
                maxLength={24}
                className="w-full min-h-[48px] pl-10 pr-4 rounded-xl bg-[#F4F7FE] border border-slate-200 text-sm text-[#0B1D39] font-mono tabular-nums placeholder:font-sans placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
              />
            </div>

            {(mode === 'register' || mode === 'forgot') && (
              <div className="relative">
                <Mail className="w-4 h-4 text-[#0B1D39] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="email"
                  value={recoveryEmail}
                  onChange={(e) => setRecoveryEmail(e.target.value)}
                  placeholder={mode === 'register' ? 'Recovery Email (Optional)' : 'Recovery Email'}
                  maxLength={160}
                  className="w-full min-h-[48px] pl-10 pr-4 rounded-xl bg-[#F4F7FE] border border-slate-200 text-sm text-[#0B1D39] placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
                />
              </div>
            )}

            {mode !== 'forgot' && (
              <div className="relative">
                <Lock className="w-4 h-4 text-[#0B1D39] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Password"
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

            {mode === 'register' && (
              <div className="relative">
                <Lock className="w-4 h-4 text-[#0B1D39] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Confirm Password"
                  className="w-full min-h-[48px] pl-10 pr-4 rounded-xl bg-[#F4F7FE] border border-slate-200 text-sm text-[#0B1D39] placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
                />
              </div>
            )}

            {mode === 'login' && (
              <div className="flex justify-end">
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
                : 'Send Reset Link'}
            </button>

            {mode === 'forgot' && (
              <button
                type="button"
                onClick={() => setMode('login')}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Back to Login
              </button>
            )}
          </form>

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
