# HEARASSIST — REPAIR LOG (ITERATIONS 1 & 2)

## Iteration 2 — Production Hardening (Security, Delivery Receipts, Boot Recovery, Fall Dataset, Release Config)

1. **Moved All AI/STT/Translation/Vision/Twilio Requests Behind Secure Backend Proxy (`AUD-005` Resolved)**
   - **Added:** `backend/server.mjs`, `backend/.env.example`, `src/services/aiProxyClient.ts`, `scripts/check-no-secrets.mjs`.
   - **Modified:** `.env`, `.gitignore`, `package.json`, `apiKeyPool.ts`, `speechService.ts`, `translationService.ts`, `hearassistAiService.ts`, `signLanguageService.ts`, `soundClassifier.ts`, `twilioSmsService.ts`.
   - **Details:** Migrated Groq/Sarvam keys into gitignored `backend/.env`; implemented Bearer token auth (`crypto.timingSafeEqual`), sliding-window rate limiting, payload size caps, `AbortController` timeouts, and round-robin fallback on the server. Added `npm run security:check` to fail builds if any secret leaks into `src/`, `dist/`, or `android/app/src/main/assets/public/`.
   - **Verification:** `tests/backendProxy.test.ts` PASS; `npm run security:check` PASS (`0 exposed API secrets`).

2. **Upgraded `DirectSmsPlugin` Delivery Reports & Added `BootCompletedReceiver`**
   - **Added:** `android/app/src/main/java/com/aitam/hearassist/BootCompletedReceiver.java`, `android/app/src/test/java/com/aitam/hearassist/DirectSmsAndFallLogicTest.java`.
   - **Modified:** `DirectSmsPlugin.java`, `AndroidManifest.xml`, `twilioSmsService.ts`, `AppContext.tsx`.
   - **Details:** Registered `deliveredReceiver` (`ACTION_SMS_DELIVERED`) emitting Capacitor `smsDeliveryStatus` events (`DELIVERED`/`FAILED`) so handset delivery receipts upgrade UI state from `ACCEPTED` to `DELIVERED`. Registered `BootCompletedReceiver` to restart `SosBackgroundService` on reboot when armed (catching Android 12+/14+ FGS boot restrictions cleanly).
   - **Verification:** `:app:testDebugUnitTest` & `:app:assembleDebug` PASS. Physical SIM/reboot `NOT TESTED` (no device attached).

3. **Fall Detection Stillness Pipeline & Synthetic Dataset Validation**
   - **Modified:** `src/services/sensorService.ts`, `tests/sensorService.test.ts`.
   - **Details:** Added `FallDetector` state machine requiring free-fall (`< 4.5 m/s²`) or multi-spike impact (`> threshold`) followed by 3 post-impact stillness samples near `9.81 m/s²` before triggering, with `10s` cooldown. Fixed `lastImpactTime === 0` first-trigger edge case caught by unit test.
   - **Verification:** `tests/sensorService.test.ts` (3 tests including walking/desk-tap/fall/cooldown dataset) PASS.

4. **Patched Critical `@capacitor/android` CVE & Configured Release Signing/Minify**
   - **Modified:** `package-lock.json` (`npm audit fix`), `android/app/build.gradle`.
   - **Details:** Patched critical `@capacitor/android` vulnerability (`GHSA-rvm3-566m-v7fv`); `npm audit --omit=dev` now reports **0 vulnerabilities**. Configured `release` `minifyEnabled true`, `shrinkResources true`, and `keystore.properties` / env-var signing support without embedding private keys.
