import React from 'react';
import { Download, Smartphone } from 'lucide-react';

export function AndroidApkTopBanner() {
  return (
    <div className="relative z-40 bg-gradient-to-r from-[#071A46] via-[#0B2A7A] to-[#0F4AC8] text-white border-b border-white/15">
      <div className="max-w-6xl mx-auto px-4 lg:px-8 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 text-xs sm:text-sm font-medium text-blue-100 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-white/10 flex items-center justify-center shrink-0">
            <Smartphone className="w-4 h-4 text-emerald-300" />
          </div>
          <span className="truncate">
            Android Mobile App available for permission-first screen sharing
          </span>
        </div>

        <a
          href="https://github.com/raajg5454-cmyk/Dollar/releases/download/v1.0/RemoteScreen.apk"
          download="RemoteScreen.apk"
          target="_blank"
          rel="noopener noreferrer"
          className="min-h-[38px] px-4 py-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-white text-xs sm:text-sm font-bold shadow-sm inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-all"
        >
          <Download className="w-4 h-4 shrink-0" />
          <span>Download Android App (APK)</span>
        </a>
      </div>
    </div>
  );
}
