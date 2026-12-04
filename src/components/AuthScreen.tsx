import React, { useState } from 'react';
import {
  Lock,
  Phone,
  ShieldCheck,
  AlertCircle,
  Eye,
  EyeOff,
} from 'lucide-react';
import {
  loginWithMobile,
  registerWithMobile,
} from '../services/dataService';
import { normalizePhoneDigits } from '../types';
import { SupportMascotIllustration } from './BrandLogo';
import { PWAInstallButton } from './PWAInstallButton';
import { AndroidApkTopBanner } from './AndroidApkTopBanner';

type AuthMode = 'login' | 'register';

export function AuthScreen() {
  const [mode, setMode] = useState<AuthMode>('login');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanDigits = normalizePhoneDigits(phoneNumber);
    if (cleanDigits.length < 7 || cleanDigits.length > 15) {
      setError('Please enter a valid phone number (7 to 15 digits).');
      return;
    }

    if (mode === 'register') {
      if (!password) {
        setError('Please enter a password.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Password and Confirm Password do not match.');
        return;
      }

      setLoading(true);
      try {
        await registerWithMobile({
          phoneNumber: phoneNumber.trim(),
          password,
          confirmPassword,
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to create account.');
      } finally {
        setLoading(false);
      }
      return;
    }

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
      setError(err instanceof Error ? err.message : 'Invalid phone number or password.');
    } finally {
      setLoading(false);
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
              <div className="mt-5 p-3.5 rounded-xl border border-red-200 bg-red-50 text-red-800 text-xs sm:text-sm max-w-sm w-full mx-auto flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-5 space-y-3.5 max-w-sm w-full mx-auto">
              <div className="relative">
                <Phone className="w-4 h-4 text-[#0B1D39] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="tel"
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  placeholder="Phone Number"
                  maxLength={24}
                  required
                  className="w-full min-h-[48px] pl-10 pr-4 rounded-xl bg-[#F4F7FE] border border-slate-200 text-sm text-[#0B1D39] font-mono tabular-nums placeholder:font-sans placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1652E5]"
                />
              </div>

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

              {mode === 'register' && (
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

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[48px] rounded-xl bg-gradient-to-r from-[#1652E5] to-[#0F4AC8] hover:from-[#1245C4] hover:to-[#0B3AA0] disabled:opacity-60 text-white text-sm font-semibold shadow-sm transition-all whitespace-nowrap"
              >
                {loading
                  ? 'Please wait...'
                  : mode === 'login'
                  ? 'Login'
                  : 'Create Account'}
              </button>
            </form>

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
