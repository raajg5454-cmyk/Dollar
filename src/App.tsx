import React, { useEffect, useState } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import { auth, testFirestoreConnection } from './firebase';
import {
  checkIsAdmin,
  ensureUserProfile,
  subscribeToUserProfile,
} from './services/firestoreService';
import { UserProfile } from './types';
import { ErrorBoundary } from './components/ErrorBoundary';
import { SplashScreen } from './components/BrandLogo';
import { AuthScreen } from './components/AuthScreen';
import { UserApp } from './components/UserApp';
import { AdminConsole } from './components/AdminConsole';
import { OfflineIndicator } from './components/PWAInstallButton';

function MainRouter() {
  const [initializing, setInitializing] = useState(true);
  const [profileReady, setProfileReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [firestoreConnected, setFirestoreConnected] = useState(true);
  const [viewMode, setViewMode] = useState<'user' | 'admin'>(() => {
    if (typeof window !== 'undefined' && window.location.hash.startsWith('#/admin')) {
      return 'admin';
    }
    return 'user';
  });

  useEffect(() => {
    let active = true;
    const minSplash = new Promise((resolve) => window.setTimeout(resolve, 700));
    const dbCheck = testFirestoreConnection().then((ok) => {
      if (active) setFirestoreConnected(ok);
    });

    const unsubAuth = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!active) return;
      setUser(firebaseUser);
      if (firebaseUser) {
        setProfileReady(false);
        try {
          await ensureUserProfile(firebaseUser);
          const adminFlag = await checkIsAdmin(firebaseUser);
          if (active) {
            setIsAdmin(adminFlag);
            setProfileReady(true);
          }
        } catch (err) {
          console.error('Auth bootstrap error:', err);
          if (active) setProfileReady(true);
        }
      } else {
        setProfile(null);
        setIsAdmin(false);
        setProfileReady(false);
      }
      await Promise.all([minSplash, dbCheck]);
      if (active) setInitializing(false);
    });

    return () => {
      active = false;
      unsubAuth();
    };
  }, []);

  useEffect(() => {
    if (!user || !profileReady) return;
    const unsubProfile = subscribeToUserProfile(user.uid, setProfile);
    return () => unsubProfile();
  }, [user?.uid, profileReady]);

  useEffect(() => {
    const onHashChange = () => {
      if (window.location.hash.startsWith('#/admin')) {
        setViewMode('admin');
      } else {
        setViewMode('user');
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  if (initializing || (user && !profileReady)) {
    return <SplashScreen />;
  }

  if (!user) {
    return <AuthScreen />;
  }

  if (viewMode === 'admin' && isAdmin) {
    return (
      <AdminConsole
        user={user}
        onSwitchToUserApp={() => {
          window.location.hash = '#/';
          setViewMode('user');
        }}
      />
    );
  }

  if (viewMode === 'admin' && !isAdmin) {
    return (
      <div className="min-h-screen bg-white flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-2xl border border-slate-200 bg-slate-50 p-6 text-center space-y-4">
          <h2 className="text-lg font-bold text-[#0B1D39]">Admin Access Required</h2>
          <p className="text-sm text-slate-600">
            Your signed-in account ({user.email || user.uid}) does not have administrator
            privileges. Only authorized support administrators can access the Admin Console.
          </p>
          <button
            type="button"
            onClick={() => {
              window.location.hash = '#/';
              setViewMode('user');
            }}
            className="min-h-[44px] px-5 rounded-xl bg-[#0B1D39] text-white text-sm font-semibold"
          >
            Return to User App
          </button>
        </div>
      </div>
    );
  }

  return (
    <UserApp
      user={user}
      profile={profile}
      isAdmin={isAdmin}
      firestoreConnected={firestoreConnected}
      onSwitchToAdmin={() => {
        window.location.hash = '#/admin';
        setViewMode('admin');
      }}
    />
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <MainRouter />
      <OfflineIndicator />
    </ErrorBoundary>
  );
}
