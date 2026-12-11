# HEARASSIST — SECURITY REPORT (ITERATION 6 FINAL)

**Date:** 2026-12-12

## 1. Remediated Security Controls (VERIFIED)

| ID | Issue | Fix Implemented | Status |
|---|---|---|---|
| **SEC-01** | WebView `onPermissionRequest` auto-granted all resources | Restricted to `localhost`/`127.0.0.1`/`file` and `AUDIO_CAPTURE`/`VIDEO_CAPTURE` only; blocked untrusted main-frame & `/_capacitor_http_interceptor_` navigation (`MainActivity.java`). | **VERIFIED** |
| **SEC-02** | `android:allowBackup="true"` exposed SharedPreferences | Set `android:allowBackup="false"` (`AndroidManifest.xml`). | **VERIFIED** |
| **SEC-03** | Global `android:usesCleartextTraffic="true"` | Set `android:usesCleartextTraffic="false"` (`AndroidManifest.xml`). | **VERIFIED** |
| **SEC-04** | Unused `READ_PHONE_STATE` permission | Removed from `AndroidManifest.xml`. | **VERIFIED** |
| **SEC-05** | Client-bundled Groq/Sarvam/Gemini/Twilio API keys | Moved keys to server-only `backend/.env`; routed client requests via `aiProxyClient.ts` to `backend/server.mjs` (15m HMAC `iss`/`aud`/`sid` tokens, SSRF allowlist + `redirect: 'error'`, rate limits, HTTPS `426`). | **VERIFIED** (`npm run security:check`: 0 leaks) |
| **SEC-06** | Critical CVE in `@capacitor/android` (`GHSA-rvm3-566m-v7fv`) | Patched to `@capacitor/android@8.7.1`. | **VERIFIED** (`npm audit --omit=dev`: 0 vulnerabilities) |
| **SEC-07** | Plaintext `localStorage` for Contacts, Profile & SOS History | Implemented native Android Keystore **AES-256-GCM** plugin (`SecureStoragePlugin.java`) with random 12-byte IV per write, `KeyPermanentlyInvalidatedException` handling, and safe migration (`hydrateAndMigrateSecureStorage`) preserving data on write failure. UI preferences remain in `localStorage`. | **VERIFIED** (JS migration test + JUnit IV/ciphertext test; on-device Keystore test `NOT TESTED`) |

## 2. Backup, Recovery & Reinstall Behavior
- `android:allowBackup="false"` prevents ADB/cloud backup of `HearAssistSecureVault` and `HearAssistBgPrefs`.
- Because Android Keystore keys (`hearassist_vault_v1`) are device-bound and non-exportable, uninstalling/reinstalling the app clears the Keystore alias; if a Keystore key becomes invalidated, `SecureStoragePlugin` returns `KEYSTORE_INVALIDATED` explicitly rather than crashing or silently wiping unrelated preferences.

## 3. Remaining External Security Items
- **Backend Live Deployment (`BLOCKED`)**: Requires hosting `backend/server.mjs` behind HTTPS and setting `VITE_API_BASE_URL`.
- **Release Signing (`BLOCKED`)**: Requires external `android/keystore.properties` or `HEARASSIST_KEYSTORE_*` env vars (never committed to repo).
