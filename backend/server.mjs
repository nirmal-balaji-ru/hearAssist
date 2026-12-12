import http from 'node:http';
import crypto from 'node:crypto';

const DEFAULT_TIMEOUT_MS = 8000;
const TOKEN_ISSUER = 'hearassist-proxy';
const TOKEN_AUDIENCE = 'hearassist-mobile';
const ALLOWED_UPSTREAM_HOSTS = new Set([
  'api.groq.com',
  'api.sarvam.ai',
  'generativelanguage.googleapis.com',
  'api.twilio.com',
]);

export class ServerKeyPool {
  constructor(rawKeys = '') {
    this.keys = String(rawKeys)
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    this.idx = 0;
  }

  hasKeys() {
    return this.keys.length > 0;
  }

  nextKey() {
    if (this.keys.length === 0) return '';
    const key = this.keys[this.idx];
    this.idx = (this.idx + 1) % this.keys.length;
    return key;
  }

  async execute(fn, maxAttempts = 3) {
    if (this.keys.length === 0) return null;
    const limit = Math.min(maxAttempts, this.keys.length);
    for (let i = 0; i < limit; i++) {
      const key = this.nextKey();
      if (!key) continue;
      try {
        const res = await fn(key);
        if (res !== null) return res;
      } catch {
        // Never log API keys
      }
    }
    return null;
  }
}

export function validateBackendConfig(env = process.env) {
  const warnings = [];
  const hasAnyAiProvider = Boolean(
    (env.GROQ_API_KEYS || '').trim() ||
      (env.SARVAM_API_KEYS || '').trim() ||
      (env.GEMINI_API_KEY || '').trim()
  );
  if (!hasAnyAiProvider) {
    warnings.push('No AI provider keys configured (GROQ_API_KEYS / SARVAM_API_KEYS / GEMINI_API_KEY).');
  }
  if ((env.NODE_ENV || '') === 'production' && !(env.SESSION_SIGNING_SECRET || '').trim()) {
    warnings.push('SESSION_SIGNING_SECRET is not set; using ephemeral per-process HMAC secret.');
  }
  if ((env.NODE_ENV || '') === 'production' && !(env.CORS_ORIGIN || '').trim()) {
    warnings.push('CORS_ORIGIN not set; defaulting to http://localhost in production.');
  }
  return { ok: true, hasAnyAiProvider, warnings };
}

async function fetchAllowlisted(url, init, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || !ALLOWED_UPSTREAM_HOSTS.has(parsed.hostname)) {
    throw new Error('SSRF_BLOCKED_HOST');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // redirect: 'error' prevents 3xx redirect pivots off the allowlisted host
    return await fetch(parsed.toString(), { ...init, redirect: 'error', signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function sanitizeRequestId(rawHeader) {
  if (typeof rawHeader === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(rawHeader.trim())) {
    return rawHeader.trim();
  }
  return crypto.randomUUID();
}

function sendJson(res, status, payload, requestId) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Request-Id': requestId || '',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let total = 0;
    let settled = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.pause();
        reject(new Error('PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

function timingSafeEqualsStr(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function issueScopedSessionToken(
  secret,
  scopes = ['stt', 'translate', 'chat', 'vision'],
  ttlSeconds = 900,
  sessionBinding = ''
) {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    iss: TOKEN_ISSUER,
    aud: TOKEN_AUDIENCE,
    sub: 'hearassist-client',
    sid: sessionBinding || crypto.randomUUID(),
    scopes,
    iat: nowSec,
    exp: nowSec + ttlSeconds,
    jti: crypto.randomUUID(),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return { token: `${encoded}.${sig}`, expiresAt: payload.exp * 1000, sessionId: payload.sid };
}

export function verifyScopedSessionToken(token, secret, requiredScope, expectedSessionBinding = '') {
  if (!token || !secret) return false;
  const parts = String(token).split('.');
  if (parts.length !== 2) return false;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  if (!timingSafeEqualsStr(sig, expectedSig)) return false;

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (payload.iss !== TOKEN_ISSUER || payload.aud !== TOKEN_AUDIENCE) {
      return false;
    }
    if (typeof payload.exp !== 'number' || payload.exp < Math.floor(Date.now() / 1000)) {
      return false;
    }
    if (expectedSessionBinding && payload.sid !== expectedSessionBinding) {
      return false;
    }
    if (requiredScope && (!Array.isArray(payload.scopes) || !payload.scopes.includes(requiredScope))) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function createHearAssistProxyServer(config = {}) {
  const groqPool = new ServerKeyPool(config.groqKeys ?? process.env.GROQ_API_KEYS ?? '');
  const sarvamPool = new ServerKeyPool(config.sarvamKeys ?? process.env.SARVAM_API_KEYS ?? '');
  const geminiKey = (config.geminiKey ?? process.env.GEMINI_API_KEY ?? '').trim();
  const apiToken = (config.apiToken ?? process.env.HEARASSIST_API_TOKEN ?? '').trim();
  const sessionSecret = (
    config.sessionSecret ??
    process.env.SESSION_SIGNING_SECRET ??
    crypto.randomBytes(32).toString('hex')
  ).trim();
  const requireAuth = Boolean(config.requireAuth ?? (apiToken.length > 0));
  const requireSessionAuth = Boolean(
    config.requireSessionAuth ?? (process.env.REQUIRE_TOKEN_FOR_SESSION === 'true')
  );
  const isProd = (config.nodeEnv ?? process.env.NODE_ENV ?? '') === 'production';
  const enforceHttps = Boolean(config.enforceHttps ?? (isProd && process.env.ALLOW_INSECURE_HTTP !== 'true'));
  const twilioSid = (config.twilioSid ?? process.env.TWILIO_ACCOUNT_SID ?? '').trim();
  const twilioAuth = (config.twilioAuth ?? process.env.TWILIO_AUTH_TOKEN ?? '').trim();
  const twilioFrom = (config.twilioFrom ?? process.env.TWILIO_PHONE_NUMBER ?? '').trim();

  const rateLimitMax = config.rateLimitMax ?? 60;
  const sessionRateLimitMax = config.sessionRateLimitMax ?? 10;
  const expensiveAiRateLimitMax = config.expensiveAiRateLimitMax ?? 25;
  const rateWindowMs = config.rateWindowMs ?? 60_000;
  const rateMap = new Map();

  const metrics = {
    totalRequests: 0,
    rateLimited: 0,
    authFailures: 0,
    providerSuccess: { groq: 0, sarvam: 0, gemini: 0, twilio: 0 },
    providerFailures: { groq: 0, sarvam: 0, gemini: 0, twilio: 0 },
  };

  function isRateLimited(bucketKey, maxCount) {
    const now = Date.now();
    const bucket = rateMap.get(bucketKey) || { count: 0, resetAt: now + rateWindowMs };
    if (now > bucket.resetAt) {
      bucket.count = 0;
      bucket.resetAt = now + rateWindowMs;
    }
    bucket.count += 1;
    rateMap.set(bucketKey, bucket);
    return bucket.count > maxCount;
  }

  function isAuthorized(authHeader, requiredScope, sessionBinding = '') {
    if (!requireAuth && !authHeader) return true;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
    const token = authHeader.slice(7).trim();
    if (apiToken && timingSafeEqualsStr(token, apiToken)) return true;
    return verifyScopedSessionToken(token, sessionSecret, requiredScope, sessionBinding);
  }

  function logEvent(requestId, method, path, status, startedAt) {
    if (config.silentLogs) return;
    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        requestId,
        method,
        path,
        status,
        durationMs: Date.now() - startedAt,
      })
    );
  }

  return http.createServer(async (req, res) => {
    const requestId = sanitizeRequestId(req.headers['x-request-id']);
    const startedAt = Date.now();
    metrics.totalRequests += 1;

    const defaultOrigin = isProd ? 'https://localhost,http://localhost,capacitor://localhost' : '*';
    const rawCorsOrigin = config.corsOrigin ?? (process.env.CORS_ORIGIN || defaultOrigin);
    const allowedOrigins = rawCorsOrigin
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean);
    const requestOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    const resolvedCorsOrigin = allowedOrigins.includes('*')
      ? '*'
      : requestOrigin && allowedOrigins.includes(requestOrigin)
        ? requestOrigin
        : allowedOrigins[0] || defaultOrigin;
    res.setHeader('Access-Control-Allow-Origin', resolvedCorsOrigin);
    if (resolvedCorsOrigin !== '*') {
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Request-Id, X-Session-Id');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');

    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'X-Request-Id': requestId });
      res.end();
      return;
    }

    const url = new URL(req.url || '/', 'http://localhost');
    const finish = (status, payload) => {
      sendJson(res, status, payload, requestId);
      logEvent(requestId, req.method, url.pathname, status, startedAt);
    };

    if (req.method === 'GET' && url.pathname === '/health') {
      finish(200, {
        ok: true,
        providers: {
          groqConfigured: groqPool.hasKeys(),
          sarvamConfigured: sarvamPool.hasKeys(),
          geminiConfigured: Boolean(geminiKey),
          twilioConfigured: Boolean(twilioSid && twilioAuth && twilioFrom),
        },
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/ready') {
      const ready = groqPool.hasKeys() || sarvamPool.hasKeys() || Boolean(geminiKey);
      finish(ready ? 200 : 503, { ready });
      return;
    }

    if (enforceHttps) {
      const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
      const isLoopback = host.startsWith('127.0.0.1') || host.startsWith('localhost');
      if (proto === 'http' || (proto !== 'https' && !isLoopback)) {
        finish(426, { error: 'HTTPS required in production' });
        return;
      }
    }

    if (req.method === 'GET' && url.pathname === '/metrics') {
      if (!isAuthorized(req.headers.authorization, 'metrics')) {
        metrics.authFailures += 1;
        finish(401, { error: 'Unauthorized' });
        return;
      }
      finish(200, { ...metrics, uptimeSeconds: Math.round(process.uptime()) });
      return;
    }

    const ip = req.socket?.remoteAddress || 'unknown';
    if (isRateLimited(`global:${ip}`, rateLimitMax)) {
      metrics.rateLimited += 1;
      finish(429, { error: 'Rate limit exceeded. Try again shortly.' });
      return;
    }

    // Issue short-lived scoped session token (strictly rate-limited)
    if (req.method === 'POST' && url.pathname === '/api/auth/session') {
      if (isRateLimited(`session:${ip}`, sessionRateLimitMax)) {
        metrics.rateLimited += 1;
        finish(429, { error: 'Too many session requests. Try again shortly.' });
        return;
      }
      if (requireSessionAuth && apiToken && !isAuthorized(req.headers.authorization)) {
        metrics.authFailures += 1;
        finish(401, { error: 'Unauthorized' });
        return;
      }
      const sessionBinding =
        typeof req.headers['x-session-id'] === 'string' ? req.headers['x-session-id'].trim() : '';
      const issued = issueScopedSessionToken(
        sessionSecret,
        ['stt', 'translate', 'chat', 'vision'],
        900,
        sessionBinding
      );
      finish(200, issued);
      return;
    }

    const scopeByPath = {
      '/api/stt': 'stt',
      '/api/translate': 'translate',
      '/api/chat': 'chat',
      '/api/sign-vision': 'vision',
      '/api/sms': 'sms',
    };

    const sessionBinding =
      typeof req.headers['x-session-id'] === 'string' ? req.headers['x-session-id'].trim() : '';

    if (!isAuthorized(req.headers.authorization, scopeByPath[url.pathname], sessionBinding)) {
      metrics.authFailures += 1;
      finish(401, { error: 'Unauthorized' });
      return;
    }

    if (req.method !== 'POST') {
      finish(405, { error: 'Method not allowed' });
      return;
    }

    if (url.pathname === '/api/stt' || url.pathname === '/api/sign-vision') {
      if (isRateLimited(`expensive:${ip}`, expensiveAiRateLimitMax)) {
        metrics.rateLimited += 1;
        finish(429, { error: 'AI media rate limit exceeded. Try again shortly.' });
        return;
      }
    }

    try {
      if (url.pathname === '/api/stt') {
        const body = await readJsonBody(req, 5 * 1024 * 1024);
        const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64 : '';
        const mimeType = typeof body.mimeType === 'string' ? body.mimeType : 'audio/webm';
        const filename = typeof body.filename === 'string' ? body.filename : 'speech.webm';
        const preferredProvider = body.preferredProvider === 'sarvam' ? 'sarvam' : 'groq';
        const allowFallback = body.allowFallback === true;

        if (!audioBase64) {
          finish(400, { error: 'audioBase64 is required' });
          return;
        }
        if (!groqPool.hasKeys() && !sarvamPool.hasKeys()) {
          finish(503, { error: 'No speech provider configured on backend' });
          return;
        }

        const audioBuf = Buffer.from(audioBase64, 'base64');
        const blob = new Blob([audioBuf], { type: mimeType });

        const tryGroq = async () => {
          if (!groqPool.hasKeys()) return null;
          const text = await groqPool.execute(async (key) => {
            const fd = new FormData();
            fd.append('file', blob, filename);
            fd.append('model', 'whisper-large-v3-turbo');
            const r = await fetchAllowlisted('https://api.groq.com/openai/v1/audio/transcriptions', {
              method: 'POST',
              headers: { Authorization: `Bearer ${key}` },
              body: fd,
            });
            if (!r.ok) return null;
            const d = await r.json();
            return d.text?.trim() ?? '';
          });
          if (text !== null) {
            metrics.providerSuccess.groq += 1;
            return { text, provider: 'groq' };
          }
          metrics.providerFailures.groq += 1;
          return null;
        };

        const trySarvam = async () => {
          if (!sarvamPool.hasKeys()) return null;
          const text = await sarvamPool.execute(async (key) => {
            const fd = new FormData();
            fd.append('file', blob, filename);
            fd.append('model', 'saaras:v4');
            fd.append('mode', 'transcribe');
            const r = await fetchAllowlisted('https://api.sarvam.ai/speech-to-text', {
              method: 'POST',
              headers: { 'api-subscription-key': key },
              body: fd,
            });
            if (!r.ok) return null;
            const d = await r.json();
            return d.transcript?.trim() ?? '';
          });
          if (text !== null) {
            metrics.providerSuccess.sarvam += 1;
            return { text, provider: 'sarvam' };
          }
          metrics.providerFailures.sarvam += 1;
          return null;
        };

        const primaryRes = preferredProvider === 'sarvam' ? await trySarvam() : await tryGroq();
        if (primaryRes) {
          finish(200, primaryRes);
          return;
        }

        if (allowFallback) {
          const fallbackRes = preferredProvider === 'sarvam' ? await tryGroq() : await trySarvam();
          if (fallbackRes) {
            finish(200, fallbackRes);
            return;
          }
        }

        finish(502, {
          error: allowFallback
            ? 'All speech providers failed or timed out'
            : `Primary speech provider (${preferredProvider}) failed; cross-provider fallback disabled for audio privacy`,
        });
        return;
      }

      if (url.pathname === '/api/translate') {
        const body = await readJsonBody(req, 32 * 1024);
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        const targetLangCode = typeof body.targetLangCode === 'string' ? body.targetLangCode.trim() : '';
        const targetLangLabel = typeof body.targetLangLabel === 'string' ? body.targetLangLabel.trim() : targetLangCode;

        if (!text || !targetLangCode) {
          finish(400, { error: 'text and targetLangCode are required' });
          return;
        }

        if (groqPool.hasKeys()) {
          const translated = await groqPool.execute(async (key) => {
            const r = await fetchAllowlisted('https://api.groq.com/openai/v1/chat/completions', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
              body: JSON.stringify({
                model: 'openai/gpt-oss-20b',
                temperature: 0.1,
                messages: [
                  {
                    role: 'system',
                    content: `You are a real-time speech translator. Translate the user's text into ${targetLangLabel}. Output ONLY the translated text without quotes or explanations.`,
                  },
                  { role: 'user', content: text },
                ],
              }),
            });
            if (!r.ok) return null;
            const d = await r.json();
            return d.choices?.[0]?.message?.content?.trim() || null;
          });
          if (translated) {
            metrics.providerSuccess.groq += 1;
            finish(200, { translatedText: translated, provider: 'groq' });
            return;
          }
          metrics.providerFailures.groq += 1;
        }

        if (sarvamPool.hasKeys()) {
          const translated = await sarvamPool.execute(async (key) => {
            const r = await fetchAllowlisted('https://api.sarvam.ai/translate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'api-subscription-key': key },
              body: JSON.stringify({
                input: text,
                source_language_code: 'auto',
                target_language_code: targetLangCode,
                model: 'mayura:v1',
              }),
            });
            if (!r.ok) return null;
            const d = await r.json();
            return d.translated_text || null;
          });
          if (translated) {
            metrics.providerSuccess.sarvam += 1;
            finish(200, { translatedText: translated, provider: 'sarvam' });
            return;
          }
          metrics.providerFailures.sarvam += 1;
        }

        finish(502, { error: 'Translation providers unavailable' });
        return;
      }

      if (url.pathname === '/api/chat') {
        const body = await readJsonBody(req, 32 * 1024);
        const message = typeof body.message === 'string' ? body.message.trim() : '';
        const contextTopic = typeof body.contextTopic === 'string' ? body.contextTopic : 'Emergency & Accessibility';
        const systemPrompt = typeof body.systemPrompt === 'string' ? body.systemPrompt : '';
        if (!message) {
          finish(400, { error: 'message is required' });
          return;
        }

        if (groqPool.hasKeys()) {
          const reply = await groqPool.execute(async (key) => {
            const r = await fetchAllowlisted('https://api.groq.com/openai/v1/chat/completions', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
              body: JSON.stringify({
                model: 'openai/gpt-oss-20b',
                temperature: 0.6,
                messages: [
                  { role: 'system', content: systemPrompt },
                  { role: 'user', content: `Current Learning Topic Context: ${contextTopic}\nUser Question: ${message}` },
                ],
              }),
            });
            if (!r.ok) return null;
            const d = await r.json();
            return d.choices?.[0]?.message?.content || null;
          });
          if (reply) {
            metrics.providerSuccess.groq += 1;
            finish(200, { reply, provider: 'groq' });
            return;
          }
          metrics.providerFailures.groq += 1;
        }

        if (geminiKey) {
          const r = await fetchAllowlisted(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${geminiKey}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                contents: [{ parts: [{ text: `${systemPrompt}\n\nTopic: ${contextTopic}\nUser: ${message}` }] }],
              }),
            }
          );
          if (r.ok) {
            const d = await r.json();
            const reply = d.candidates?.[0]?.content?.parts?.[0]?.text;
            if (reply) {
              metrics.providerSuccess.gemini += 1;
              finish(200, { reply, provider: 'gemini' });
              return;
            }
          }
          metrics.providerFailures.gemini += 1;
        }

        finish(502, { error: 'Chat AI providers unavailable' });
        return;
      }

      if (url.pathname === '/api/sign-vision') {
        const body = await readJsonBody(req, 1.5 * 1024 * 1024);
        const imageDataUrl = typeof body.imageDataUrl === 'string' ? body.imageDataUrl : '';
        if (!imageDataUrl.startsWith('data:image/')) {
          finish(400, { error: 'Valid imageDataUrl is required' });
          return;
        }
        if (!groqPool.hasKeys()) {
          finish(503, { error: 'Vision provider not configured on backend' });
          return;
        }

        const label = await groqPool.execute(async (key) => {
          const r = await fetchAllowlisted('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
            body: JSON.stringify({
              model: 'qwen/qwen3.8-27b',
              temperature: 0.1,
              max_tokens: 150,
              messages: [
                {
                  role: 'system',
                  content: 'You are an ASL/ISL sign language recognizer. Reply with ONLY the English word/short phrase, or "UNKNOWN".',
                },
                {
                  role: 'user',
                  content: [
                    { type: 'text', text: 'Identify this sign language gesture:' },
                    { type: 'image_url', image_url: { url: imageDataUrl } },
                  ],
                },
              ],
            }),
          });
          if (!r.ok) return null;
          const d = await r.json();
          const raw = d.choices?.[0]?.message?.content?.trim() || '';
          if (!raw || raw.toUpperCase().includes('UNKNOWN')) return '';
          return raw.replace(/^["']|["']$/g, '').trim();
        });

        if (label !== null) {
          metrics.providerSuccess.groq += 1;
          finish(200, { text: label, provider: 'groq-vision' });
          return;
        }
        metrics.providerFailures.groq += 1;
        finish(502, { error: 'Vision provider failed' });
        return;
      }

      if (url.pathname === '/api/sms') {
        const body = await readJsonBody(req, 16 * 1024);
        const to = typeof body.to === 'string' ? body.to.trim() : '';
        const message = typeof body.message === 'string' ? body.message.trim() : '';
        if (!to || !message) {
          finish(400, { error: 'to and message are required' });
          return;
        }
        if (!twilioSid || !twilioAuth || !twilioFrom) {
          finish(503, { error: 'Twilio backend gateway not configured' });
          return;
        }
        const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${twilioSid}/Messages.json`;
        const auth = 'Basic ' + Buffer.from(`${twilioSid}:${twilioAuth}`).toString('base64');
        const form = new URLSearchParams({ To: to, From: twilioFrom, Body: message });
        const r = await fetchAllowlisted(endpoint, {
          method: 'POST',
          headers: { Authorization: auth, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: form.toString(),
        });
        if (!r.ok) {
          metrics.providerFailures.twilio += 1;
          finish(502, { error: `Twilio rejected request (${r.status})` });
          return;
        }
        const d = await r.json();
        metrics.providerSuccess.twilio += 1;
        finish(201, { deliveryState: 'ACCEPTED', sid: d.sid || '' });
        return;
      }

      finish(404, { error: 'Not found' });
    } catch (err) {
      if (err?.message === 'PAYLOAD_TOO_LARGE') {
        finish(413, { error: 'Payload too large' });
      } else if (err?.message === 'INVALID_JSON') {
        finish(400, { error: 'Invalid JSON body' });
      } else if (err?.message === 'SSRF_BLOCKED_HOST') {
        finish(403, { error: 'Blocked upstream host' });
      } else {
        finish(500, { error: 'Internal proxy error' });
      }
    }
  });
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('server.mjs')) {
  const startup = validateBackendConfig(process.env);
  for (const w of startup.warnings) {
    console.warn(JSON.stringify({ ts: new Date().toISOString(), level: 'warn', message: w }));
  }

  const port = Number(process.env.PORT || 8787);
  const server = createHearAssistProxyServer();
  server.listen(port, () => {
    console.log(JSON.stringify({ ts: new Date().toISOString(), event: 'proxy_started', port }));
  });

  const shutdown = (signal) => {
    console.log(JSON.stringify({ ts: new Date().toISOString(), event: 'proxy_stopping', signal }));
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('uncaughtException', (err) => {
    console.error(JSON.stringify({ ts: new Date().toISOString(), event: 'uncaught_exception', message: err?.message }));
  });
  process.on('unhandledRejection', () => {
    console.error(JSON.stringify({ ts: new Date().toISOString(), event: 'unhandled_rejection' }));
  });
}
