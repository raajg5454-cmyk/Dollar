import React from 'react';
import { motion } from 'motion/react';

export function SupportMascotIllustration({ size = 112 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-label="Remote Help Support Specialist Emblem"
      className="shrink-0"
    >
      {/* Outer Shield */}
      <path
        d="M60 10L102 26V58C102 84.5 83.8 104.2 60 112C36.2 104.2 18 84.5 18 58V26L60 10Z"
        fill="#EFF6FF"
        stroke="#1652E5"
        strokeWidth="4.5"
        strokeLinejoin="round"
      />
      <path
        d="M60 17L95 30.5V57.5C95 79.5 79.8 96.2 60 103.2C40.2 96.2 25 79.5 25 57.5V30.5L60 17Z"
        fill="#DBEAFE"
      />
      {/* Support Agent Shoulders */}
      <path
        d="M36 92C38.5 77 48 70 60 70C72 70 81.5 77 84 92"
        fill="#1652E5"
      />
      <path d="M54 70L60 78L66 70H54Z" fill="#FFFFFF" />
      {/* Agent Head */}
      <circle cx="60" cy="51" r="15" fill="#FDBA74" />
      {/* Hair */}
      <path
        d="M45 49C45 39.5 51.8 34 60 34C68.2 34 75 39.5 75 49C72.5 43.5 67 41 60 41C53 41 47.5 43.5 45 49Z"
        fill="#0B1D39"
      />
      {/* Eyes & Smile */}
      <circle cx="54.5" cy="51.5" r="1.8" fill="#0B1D39" />
      <circle cx="65.5" cy="51.5" r="1.8" fill="#0B1D39" />
      <path
        d="M55.5 57.5C57 59.5 63 59.5 64.5 57.5"
        stroke="#0B1D39"
        strokeWidth="2"
        strokeLinecap="round"
      />
      {/* Headset Band & Earcups */}
      <path
        d="M43 50C43 39.5 50.6 31 60 31C69.4 31 77 39.5 77 50"
        stroke="#0B1D39"
        strokeWidth="3.5"
        strokeLinecap="round"
      />
      <rect x="40" y="46" width="6" height="12" rx="3" fill="#1652E5" />
      <rect x="74" y="46" width="6" height="12" rx="3" fill="#1652E5" />
      <path
        d="M76 55C76 61 70 63 63 63"
        stroke="#0B1D39"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <circle cx="62" cy="63" r="2.2" fill="#0B1D39" />
    </svg>
  );
}

export function BrandLogo({ size = 36 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-label="Remote Help Support Logo"
      className="shrink-0"
    >
      <path
        d="M20 3L35 8.8V20.5C35 29.8 28.5 36.2 20 38.5C11.5 36.2 5 29.8 5 20.5V8.8L20 3Z"
        fill="#0F4AC8"
        stroke="#FFFFFF"
        strokeWidth="2"
      />
      <path
        d="M12.5 20C12.5 15.8 15.8 12.5 20 12.5C24.2 12.5 27.5 15.8 27.5 20"
        stroke="#FFFFFF"
        strokeWidth="2.3"
        strokeLinecap="round"
      />
      <rect x="10.5" y="18.5" width="3.8" height="7" rx="1.9" fill="#38BDF8" />
      <rect x="25.7" y="18.5" width="3.8" height="7" rx="1.9" fill="#38BDF8" />
      <path
        d="M16.5 25.5L19.2 28.2L24.5 22.8"
        stroke="#4ADE80"
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function AgentAvatar({ size = 40 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 44 44"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="shrink-0 rounded-full"
      aria-hidden="true"
    >
      <circle cx="22" cy="22" r="22" fill="#DBEAFE" />
      <path
        d="M10 40C11.8 32.5 16.2 29 22 29C27.8 29 32.2 32.5 34 40"
        fill="#1652E5"
      />
      <circle cx="22" cy="19" r="8" fill="#FDBA74" />
      <path
        d="M14 18C14 13 17.5 10 22 10C26.5 10 30 13 30 18C28.5 15.2 25.5 14 22 14C18.5 14 15.5 15.2 14 18Z"
        fill="#0B1D39"
      />
      <circle cx="19.2" cy="19.5" r="1.1" fill="#0B1D39" />
      <circle cx="24.8" cy="19.5" r="1.1" fill="#0B1D39" />
      <path
        d="M19.5 22.8C20.5 24 23.5 24 24.5 22.8"
        stroke="#0B1D39"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function SplashScreen() {
  return (
    <div className="min-h-screen bg-white relative overflow-hidden flex flex-col items-center justify-center px-6 pb-24">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 flex flex-col items-center text-center"
      >
        <SupportMascotIllustration size={136} />
        <h1 className="mt-5 text-3xl font-extrabold tracking-tight text-[#0B1D39] leading-tight">
          Remote
          <br />
          Help Support
        </h1>
        <p className="mt-2 text-sm font-medium text-slate-600">
          Get Instant Help for Any Problem
        </p>

        {/* Smooth Circular Loading Spinner */}
        <div className="mt-8 w-10 h-10 rounded-full border-4 border-slate-200 border-t-[#1652E5] animate-spin" />
      </motion.div>

      {/* Bottom Royal-Blue Layered Waves */}
      <svg
        className="absolute bottom-0 left-0 right-0 w-full h-36 pointer-events-none"
        viewBox="0 0 1440 220"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path
          d="M0,120 C320,210 640,30 980,120 C1200,175 1340,140 1440,110 L1440,220 L0,220 Z"
          fill="#DBEAFE"
        />
        <path
          d="M0,150 C360,80 720,230 1120,130 C1280,90 1380,120 1440,140 L1440,220 L0,220 Z"
          fill="#1652E5"
        />
        <path
          d="M0,185 C420,145 840,225 1440,165 L1440,220 L0,220 Z"
          fill="#0B338C"
        />
      </svg>
    </div>
  );
}
