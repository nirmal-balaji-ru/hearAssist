import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createHearAssistProxyServer,
  issueScopedSessionToken,
  verifyScopedSessionToken,
  validateBackendConfig,
} from '../backend/server.mjs';

test('validateBackendConfig warns cleanly when provider keys or signing secret are missing', () => {
  const res = validateBackendConfig({ NODE_ENV: 'production' });
  assert.equal(res.ok, true);
  assert.equal(res.hasAnyAiProvider, false);
  assert.ok(res.warnings.length >= 2);
});

test('Scoped session tokens enforce iss, aud, sid binding, expiry, tampering, and scope checks', () => {
  const secret = 'unit-test-hmac-secret';
  const issued = issueScopedSessionToken(secret, ['stt', 'translate'], 60, 'device-sess-1');
  assert.equal(verifyScopedSessionToken(issued.token, secret, 'stt', 'device-sess-1'), true);
  assert.equal(verifyScopedSessionToken(issued.token, secret, 'stt', 'wrong-sess'), false);
  assert.equal(verifyScopedSessionToken(issued.token, secret, 'sms', 'device-sess-1'), false);
  assert.equal(verifyScopedSessionToken(`${issued.token}tamper`, secret, 'stt'), false);

  const expired = issueScopedSessionToken(secret, ['stt'], -10);
  assert.equal(verifyScopedSessionToken(expired.token, secret, 'stt'), false);
});

test('HearAssist backend proxy enforces auth, HTTPS in prod, session rate limits, oversized payload, and readiness', async () => {
  const server = createHearAssistProxyServer({
    apiToken: 'admin-token',
    sessionSecret: 'session-secret-123',
    requireAuth: true,
    nodeEnv: 'production',
    enforceHttps: true,
    silentLogs: true,
    rateLimitMax: 20,
    sessionRateLimitMax: 2,
    rateWindowMs: 60_000,
    groqKeys: '',
    sarvamKeys: '',
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // 1. Non-HTTPS non-loopback host rejected with 426 in production
    const nonHttps = await fetch(`${baseUrl}/api/translate`, {
      method: 'POST',
      headers: {
        Host: 'api.hearassist.example.com',
        'X-Forwarded-Proto': 'http',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: 'Hello', targetLangCode: 'hi-IN' }),
    });
    assert.equal(nonHttps.status, 426);

    // 2. Health & Readiness
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    assert.ok(health.headers.get('x-request-id'));
    const ready = await fetch(`${baseUrl}/ready`);
    assert.equal(ready.status, 503);

    // 3. Session creation rate-limited after 2 requests
    const s1 = await fetch(`${baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'X-Session-Id': 'dev-1' },
    });
    assert.equal(s1.status, 200);
    const { token } = await s1.json();

    const s2 = await fetch(`${baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token' },
    });
    assert.equal(s2.status, 200);

    const s3 = await fetch(`${baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token' },
    });
    assert.equal(s3.status, 429);

    // 4. Session-bound token rejected if X-Session-Id mismatches
    const wrongBinding = await fetch(`${baseUrl}/api/translate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Session-Id': 'dev-other',
      },
      body: JSON.stringify({ text: 'Hello', targetLangCode: 'hi-IN' }),
    });
    assert.equal(wrongBinding.status, 401);

    // 5. Oversized payload on /api/translate (>32KB) returns 413
    const huge = await fetch(`${baseUrl}/api/translate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Session-Id': 'dev-1',
      },
      body: JSON.stringify({ text: 'x'.repeat(40_000), targetLangCode: 'hi-IN' }),
    });
    assert.equal(huge.status, 413);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
