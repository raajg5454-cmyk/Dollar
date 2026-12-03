import React, { useState } from 'react';
import { Download, Smartphone, X, Share, MoreVertical } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'header' | 'card';
}

export function PWAInstallButton({ variant = 'header' }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      const outcome = await install();
      if (outcome !== 'accepted') {
        setShowGuideModal(true);
      }
      return;
    }
    setShowGuideModal(true);
  };

  return (
    <>
      {variant === 'header' ? (
        <button
          type="button"
          onClick={handleClick}
          className="px-3.5 py-2 min-h-[38px] rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-semibold transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Install App</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={handleClick}
          className="w-full rounded-2xl bg-white border border-slate-200/80 p-4 sm:p-5 shadow-xs hover:border-[#1652E5]/50 transition-all flex items-center justify-between gap-4 text-left"
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-[#EFF6FF] text-[#1652E5] flex items-center justify-center shrink-0">
              <Download className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold text-[#0B1D39]">
                Install Remote Help Support App
              </div>
              <div className="text-xs text-slate-500 mt-0.5">
                {isInstallable
                  ? 'Tap to install on your Home Screen for one-tap support access'
                  : 'Add to your Home Screen as a standalone mobile app'}
              </div>
            </div>
          </div>
          <span className="px-4 py-2 rounded-xl bg-[#1652E5] text-white text-xs font-bold shrink-0 whitespace-nowrap">
            Install
          </span>
        </button>
      )}

      {showGuideModal && (
        <div className="fixed inset-0 z-50 bg-[#0B1D39]/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 border border-slate-200 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-[#EFF6FF] text-[#1652E5] flex items-center justify-center">
                  <Smartphone className="w-5 h-5" />
                </div>
                <h3 className="text-lg font-extrabold text-[#0B1D39]">
                  Install Remote Help Support
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                aria-label="Close install guide"
                className="w-9 h-9 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <a
              href="https://github.com/raajg5454-cmyk/Dollar/releases/download/v1.0/RemoteScreen.apk"
              download="RemoteScreen.apk"
              target="_blank"
              rel="noopener noreferrer"
              className="w-full min-h-[48px] px-4 py-3 rounded-2xl bg-gradient-to-r from-emerald-500 via-green-500 to-teal-500 hover:from-emerald-400 hover:via-green-400 hover:to-teal-400 text-white text-sm font-extrabold shadow-md shadow-emerald-500/30 ring-1 ring-emerald-300/60 flex items-center justify-center gap-2.5 transition-all"
            >
              <Download className="w-4 h-4 shrink-0" />
              <span>Download Official Android APK (6 MB)</span>
            </a>

            {isIOS ? (
              <div className="space-y-2.5 text-sm text-slate-600 bg-[#F4F7FE] p-4 rounded-2xl border border-slate-200/80">
                <p className="font-bold text-[#0B1D39]">Install on iPhone / iPad (Safari):</p>
                <p className="flex items-center gap-2">
                  1. Tap the <Share className="w-4 h-4 text-[#1652E5] inline" />{' '}
                  <strong>Share</strong> button in Safari&apos;s toolbar.
                </p>
                <p>
                  2. Scroll down and tap <strong>Add to Home Screen</strong>.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5 text-sm text-slate-600 bg-[#F4F7FE] p-4 rounded-2xl border border-slate-200/80">
                <p className="font-bold text-[#0B1D39]">Install on Android / Desktop Chrome:</p>
                <p className="flex items-center gap-2">
                  1. Open the browser menu <MoreVertical className="w-4 h-4 text-[#1652E5] inline" />{' '}
                  in the top-right corner (open the Shared App URL in Chrome if viewing inside an
                  embedded preview).
                </p>
                <p>
                  2. Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.
                </p>
              </div>
            )}

            <div className="p-3.5 rounded-2xl bg-sky-50 border border-sky-200 text-xs text-slate-700 leading-relaxed">
              <strong>Note on Android Screen Sharing:</strong> Installing the PWA launches Remote
              Help Support as a standalone app and uses <code className="font-mono">getDisplayMedia()</code>{' '}
              with your permission where supported. For full background Android screen capture when
              minimized, build and install the native Android APK from <code className="font-mono">/android</code>.
            </div>

            <button
              type="button"
              onClick={() => setShowGuideModal(false)}
              className="w-full min-h-[44px] rounded-xl bg-[#0B1D39] text-white text-sm font-semibold"
            >
              Got It
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div className="fixed bottom-20 lg:bottom-4 left-4 z-50 flex items-center gap-2 rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-semibold text-white shadow-lg">
      <span className="h-2 w-2 rounded-full bg-white animate-pulse" />
      <span>Offline Mode — Reconnecting when network returns</span>
    </div>
  );
}
