# Remote Help Support — Architecture, Android APK & Deployment Guide

## 1. Backend Architecture
- **`server.ts`** runs Express + HTTP + WebSocket (`/ws`) on port `3000`.
- **Token Verification**: Every `/api/*` protected endpoint and WebSocket `auth` handshake verifies the caller's Firebase ID Token using `firebase-admin` (`verifyIdToken`).
- **Room-Scoped Signaling**: WebRTC `webrtc:offer`, `webrtc:answer`, `webrtc:ice`, and session lifecycle events are relayed exclusively between the authenticated session owner (`userId`) and an authorized support administrator (`isAdmin`).
- **Firestore Persistence**:
  - `/users/{userId}` — Operational profile (`displayName`, `devicePlatform`, `isOnline`, `isBlocked`).
  - `/users/{userId}/private/info` — PII-isolated phone number and email (accessible only to owner and authorized admins).
  - `/supportRequests/{requestId}` — Full session lifecycle with explicit `consentGranted` and `screenSharingActive` flags.
  - `/supportRequests/{requestId}/messages/{messageId}` — Immutable chat history secured by the Master Gate rule.

## 2. Firebase Setup Instructions
1. Open the [Firebase Console](https://console.firebase.google.com/) for project `ringed-coda-wv0ns`.
2. **Enable Mobile/Password Sign-In**: Go to **Authentication -> Sign-in method**, click **Add new provider -> Email/Password**, and enable it. (Google Sign-In is already active.)
3. **Additional Admins**: Add any extra support technician UID to `/admins/{uid}` in Firestore (`uid`, `email`, `displayName`, `createdAt`).
4. **Security Rules**: Deployed from `/firestore.rules` via `DeployRules`. Review and harden further before broad public launch.

## 3. Android APK Build Instructions (`/android`)
1. Open `/android` in **Android Studio (Ladybug or newer)** with JDK 17 and Android SDK 35.
2. In Firebase Console, add an **Android app** (`com.remotehelp.support`) to project `ringed-coda-wv0ns` and download `google-services.json` into `/android/app/google-services.json`.
3. Update `APP_BASE_URL` in `/android/app/build.gradle.kts` to your deployed HTTPS URL.
4. Ensure you include a release keystore in `signingConfigs` for production distribution.
5. Build the installable APK:
   ```bash
   ./gradlew assembleRelease
   ```
   Output APK: `/android/app/build/outputs/apk/release/app-release.apk`.
6. **Permission Compliance**: `MainActivity.kt` launches `MediaProjectionManager.createScreenCaptureIntent()` only after explicit user action, and `ScreenCaptureForegroundService.kt` runs with `foregroundServiceType="mediaProjection"` and a non-dismissible notification with a **Stop Sharing** button.

## 4. Production Deployment Instructions
1. **TURN Server (Recommended for Mobile Networks)**: Provision `coturn` or a managed TURN provider and configure `TURN_URL`, `TURN_USERNAME`, and `TURN_CREDENTIAL` environment variables in Secrets (exposed via authenticated `GET /api/ice-config`).
2. **Build & Run**:
   ```bash
   npm run build
   npm start
   ```
3. Ensure TLS (`https://` / `wss://`) is terminated at your reverse proxy or Cloud Run ingress, as `getDisplayMedia()`, `getUserMedia()`, and Android WebView WebRTC require a secure origin.
