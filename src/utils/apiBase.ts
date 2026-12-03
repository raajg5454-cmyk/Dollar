const DEFAULT_SHARED_BACKEND_URL = 'https://dolaar.ai.studio';

export function isLocalAppShell(): boolean {
  if (typeof window === 'undefined') return false;
  const proto = window.location.protocol;
  const host = window.location.hostname;
  const port = window.location.port;

  if (proto === 'capacitor:' || proto === 'file:') {
    return true;
  }
  const hasCapacitor = Boolean(
    (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
      ?.isNativePlatform?.()
  );
  if (hasCapacitor) {
    return true;
  }
  if ((host === 'localhost' || host === '127.0.0.1') && port !== '3000') {
    return true;
  }
  return false;
}

export function getApiBaseUrl(): string {
  const configured =
    typeof import.meta !== 'undefined' &&
    typeof import.meta.env?.VITE_API_BASE_URL === 'string'
      ? import.meta.env.VITE_API_BASE_URL.trim().replace(/\/+$/, '')
      : '';

  if (configured) {
    return configured;
  }

  if (isLocalAppShell()) {
    return DEFAULT_SHARED_BACKEND_URL;
  }

  return '';
}

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${getApiBaseUrl()}${normalizedPath}`;
}

export function getWsUrl(): string {
  const base = getApiBaseUrl();
  if (base) {
    return `${base.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:')}/ws`;
  }
  if (typeof window === 'undefined') {
    return 'ws://localhost:3000/ws';
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}
