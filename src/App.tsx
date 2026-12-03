import React, { useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, testFirestoreConnection } from './firebase';
import {
  AuthSessionPayload,
  onAppSessionChange,
  restoreServerSession,
  subscribeToCurrentProfile,
  syncFirebaseUserToBackend,
} from './services/dataService';
import { UserPrivateInfo, UserProfile } from './types';
import { ErrorBoundary } from './components/ErrorBoundary';
import { SplashScreen } from './components/BrandLogo';
import { AuthScreen } from './components/AuthScreen';
import { UserApp } from './components/UserApp';
import { AdminConsole } from './components/AdminConsole';
import { OfflineIndicator } from './components/PWAInstallButton';

function MainRouter() {
  const [initializing, setInitializing] = useState(true);
  const [session, setSession] = useState<AuthSessionPayload | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [privateInfo, setPrivateInfo] = useState<UserPrivateInfo | null>(null);
  const [firestoreConnected, setFirestoreConnected] = useState(true);
  const [viewMode, setViewMode] = useState<'user' | 'admin'>(() => {
    if (typeof window !== 'undefined' && window.location.hash.startsWith('#/admin')) {
      return 'admin';
    }
    return 'user';
  });

  useEffect(() => {
    let active = true;
    const minSplash = new Promise((resolve) => window.setTimeout(resolve, 600));
    const dbCheck = testFirestoreConnection().then((ok) => {
      if (active) setFirestoreConnected(ok);
    });

    const unsubAppSession = onAppSessionChange((nextSession) => {
      if (!active) return;
      setSession(nextSession);
      if (nextSession) {
        setProfile(nextSession.profile);
        setPrivateInfo(nextSession.privateInfo);
      } else {
        setProfile(null);
        setPrivateInfo(null);
      }
    });

    const bootstrapAuth = async () => {
      await restoreServerSession();

      let firstAuthEventHandled = false;
      const unsubFirebase = onAuthStateChanged(auth, async (firebaseUser) => {
        if (!active) return;
        if (firebaseUser) {
          try {
            await syncFirebaseUserToBackend(firebaseUser);
          } catch (err) {
            console.warn('Google account server sync unavailable:', err);
          }
        }
        if (!firstAuthEventHandled) {
          firstAuthEventHandled = true;
          await Promise.all([minSplash, dbCheck]);
          if (active) setInitializing(false);
        }
      });

      return unsubFirebase;
    };

    let unsubFirebaseFn: (() => void) | undefined;
    void bootstrapAuth().then((fn) => {
      unsubFirebaseFn = fn;
    });

    return () => {
      active = false;
      unsubAppSession();
      unsubFirebaseFn?.();
    };
  }, []);

  useEffect(() => {
    if (!session?.sessionUser.uid) return;
    const unsubProfile = subscribeToCurrentProfile((nextProfile, nextPrivate) => {
      if (nextProfile) setProfile(nextProfile);
      if (nextPrivate) setPrivateInfo(nextPrivate);
    });
    return () => unsubProfile();
  }, [session?.sessionUser.uid]);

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

  if (initializing) {
    return <SplashScreen />;
  }

  if (!session) {
    return <AuthScreen />;
  }

  const isAdmin = session.sessionUser.isAdmin;

  if (viewMode === 'admin' && isAdmin) {
    return (
      <AdminConsole
        session={session}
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
            Your signed-in account (
            {session.sessionUser.phoneNumber || session.sessionUser.email || session.sessionUser.uid}
            ) does not have administrator privileges. Only authorized support administrators can
            access the Admin Console.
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
      session={session}
      profile={profile}
      privateInfo={privateInfo}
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
