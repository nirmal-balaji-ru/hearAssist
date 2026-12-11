# HearAssist Secure Backend Proxy

Zero-dependency Node.js (>=20) HTTPS-ready proxy keeping all Groq, Sarvam, Gemini, and Twilio API keys server-side.

## Required Environment Variables

See `backend/.env.example`:
- `NODE_ENV=production`
- `PORT=8787`
- `CORS_ORIGIN=http://localhost` (Capacitor Android app origin)
- `SESSION_SIGNING_SECRET` (strong random 32+ byte hex secret for HMAC session tokens)
- `HEARASSIST_API_TOKEN` (optional admin/server token for `/metrics` and restricted session issuance)
- `GROQ_API_KEYS`, `SARVAM_API_KEYS`, `GEMINI_API_KEY`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`

## Endpoints
- `GET /health` — liveness & boolean provider status (never exposes keys)
- `GET /ready` — `200` when >=1 AI provider is configured, `503` otherwise
- `GET /metrics` — request & provider counters (admin token required)
- `POST /api/auth/session` — issues 15-minute HMAC-signed scoped session token
- `POST /api/stt`, `/api/translate`, `/api/chat`, `/api/sign-vision`, `/api/sms`

## Run Locally / Docker
```bash
node backend/server.mjs
# or
docker build -t hearassist-proxy ./backend
docker run -p 8787:8787 --env-file backend/.env hearassist-proxy
```

After deploying behind HTTPS, set `VITE_API_BASE_URL=https://<your-backend-domain>` and rebuild the frontend/APK.
