// Secure Backend AI Proxy Client (keeps all API keys off the client bundle & APK)
// Uses short-lived scoped session tokens obtained at runtime via POST /api/auth/session.

export interface ProxyResponse<T> {
  ok: boolean;
  status: number;
  data: T | null;
  error?: string;
}

const RAW_BASE_URL = (import.meta.env?.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');

let cachedSessionToken = '';
let cachedSessionExpiresAt = 0;

export function getAiProxyBaseUrl(): string {
  return RAW_BASE_URL;
}

export function isAiProxyConfigured(): boolean {
  return RAW_BASE_URL.length > 0;
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function getSessionToken(): Promise<string> {
  if (cachedSessionToken && Date.now() < cachedSessionExpiresAt - 30_000) {
    return cachedSessionToken;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${RAW_BASE_URL}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return '';
    const data = (await res.json().catch(() => null)) as { token?: string; expiresAt?: number } | null;
    if (data?.token && typeof data.expiresAt === 'number') {
      cachedSessionToken = data.token;
      cachedSessionExpiresAt = data.expiresAt;
      return cachedSessionToken;
    }
    return '';
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

export async function postToAiProxy<T>(
  path: string,
  payload: Record<string, unknown>,
  timeoutMs = 8000
): Promise<ProxyResponse<T>> {
  if (!RAW_BASE_URL) {
    return {
      ok: false,
      status: 0,
      data: null,
      error: 'Backend AI proxy is not configured (set VITE_API_BASE_URL).',
    };
  }

  const token = await getSessionToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${RAW_BASE_URL}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (res.status === 401) {
      cachedSessionToken = '';
      cachedSessionExpiresAt = 0;
    }

    const json = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        data: null,
        error: json?.error || `Backend proxy HTTP ${res.status}`,
      };
    }

    return { ok: true, status: res.status, data: json as T };
  } catch (err: any) {
    return {
      ok: false,
      status: 0,
      data: null,
      error: err?.name === 'AbortError' ? 'Backend proxy request timed out' : 'Backend proxy unreachable',
    };
  } finally {
    clearTimeout(timer);
  }
}
