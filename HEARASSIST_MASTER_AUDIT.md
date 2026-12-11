# HEARASSIST — MASTER TECHNICAL AUDIT

**Date:** 2026-12-12  
**Project:** HearAssist (`com.pscmr.hearassist`, Android `minSdk 24` / `targetSdk 36`, React 19 + TypeScript + Vite 8 + Capacitor 8.5)  
**Audit Scope:** Full codebase reconnaissance across React UI, TypeScript services, Capacitor native plugins, Android Java/Manifest/Gradle, local persistence, AI/Speech APIs, assets, and test coverage.

---

## 1. Technical Dependency Map

```
[React UI Modules]
  ├─ App.tsx (MainLayout, MainContentRouter, Onboarding gate — NO ErrorBoundary)
  ├─ DashboardView / SafetyView / CountdownModal / ContactsConfig
  ├─ ICantHearYouView / SignTranslationCamera
  ├─ AwarenessView / LearnView / SettingsView
  └─ AppContext.tsx (Global state: SOS FSM, Location, Contacts, Reminders, Sound/Sensor ownership)
        │
        ├──[TypeScript Services]──────────────────────────────────────────────────
        │    ├─ twilioSmsService.ts ──► DirectSms (Capacitor) | Twilio REST | sms: URI | Simulation
        │    ├─ locationService.ts  ──► navigator.geolocation
        │    ├─ sensorService.ts    ──► window 'devicemotion' (9.81 m/s² gravity + raw magnitude)
        │    ├─ soundClassifier.ts  ──► WebAudio AnalyserNode + WebSpeech / Cloud STT keyword check
        │    ├─ speechService.ts    ──► WebSpeech | MediaRecorder + Groq Whisper / Sarvam STT + Capacitor TTS
        │    ├─ translationService.ts ─► Groq (openai/gpt-oss-20b) -> Sarvam (mayura:v1)
        │    ├─ signLanguageService.ts ► @mediapipe/tasks-vision (WASM) -> Groq Vision (qwen/qwen3.8-27b)
        │    ├─ hearassistAiService.ts ► Groq -> Gemini -> Static fallback
        │    ├─ apiKeyPool.ts       ──► VITE_GROQ_API_KEYS (9) & VITE_SARVAM_API_KEYS (5)
        │    ├─ storageService.ts   ──► window.localStorage (plaintext JSON)
        │    └─ tirthaLauncherService.ts ► ExternalLauncher (Capacitor) | window.open
        │
        └──[Android Native Layer: android/app/src/main/java/com/aitam/hearassist/]
             ├─ MainActivity.java        (Registers DirectSms, ExternalLauncher, BackgroundSos; auto-grants WebView perms)
             ├─ DirectSmsPlugin.java     (SmsManager.sendTextMessage / sendMultipartTextMessage with null PendingIntents)
             ├─ BackgroundSosPlugin.java (Syncs contacts/armed/sensitivity to SharedPreferences & starts/stops service)
             ├─ SosBackgroundService.java (specialUse FGS; TYPE_ACCELEROMETER -> immediate SMS without countdown/receipt)
             └─ ExternalLauncherPlugin.java (Intent.ACTION_VIEW external URL)
```

---

## 2. Verified Findings Registry

| ID | Severity | Area | File & Line | Summary |
|---|---|---|---|---|
| **AUD-001** | **P0** | Emergency SOS / Delivery Status | `src/services/twilioSmsService.ts:166-175`, `AppContext.tsx:242-262` | **Fake SOS success in production/web fallback**: Path D (`simulation`) returns `success: true`, causing `AppContext` to enter `'sent'` state and log `'sent'` in `SOSHistoryEvent` even though no SMS was sent. Path C (`sms:` URI) also returns `success: true` immediately even though opening a composer is not delivery. |
| **AUD-002** | **P0** | DirectSms Native Bridge | `android/.../DirectSmsPlugin.java:56-83` | **Unverified SMS dispatch**: `DirectSmsPlugin` passes `null` for `sentIntent` and `deliveryIntent` to `SmsManager`, resolving `{ success: true }` synchronously before carrier queuing/error codes (`RESULT_ERROR_GENERIC_FAILURE`, `RESULT_ERROR_NO_SERVICE`, `RESULT_ERROR_RADIO_OFF`, etc.). Also lacks empty/invalid phone validation and dual-SIM subscription fallback on API 31+. |
| **AUD-003** | **P0** | Background SOS / False Dispatch | `android/.../SosBackgroundService.java:107-191` | **Unconfirmed immediate background SMS + false-positive threshold**: `SosBackgroundService` uses a naive single-sample magnitude (`>15.0` for high, `>19.0` for medium) and immediately fires `SmsManager` with zero countdown/confirmation notification, zero `sentIntent` check, stale `getLastKnownLocation` without age/accuracy check, and posts `"Emergency SOS Sent (Background)"` without carrier acceptance. |
| **AUD-004** | **P0** | SOS Duplicate & Lifecycle Guard | `src/context/AppContext.tsx:190-267, 326-345` | **Missing idempotency & duplicate dispatch lock**: Rapid calls to `triggerSosCountdown()` during `'countdown'`/`'sending'` can reset/re-trigger countdown; `dispatchEmergencyAlert()` has no in-flight lock or unique `eventId` deduplication; pending `setTimeout` from `'automatic'` `possible_emergency` (800ms) is not cancelled if user cancels before 800ms; no persisted dispatch recovery state across restart. |
| **AUD-005** | **P0 (RESOLVED)** | Exposed API Secrets | `backend/server.mjs`, `src/services/aiProxyClient.ts`, `scripts/check-no-secrets.mjs` | **Resolved**: Moved Groq & Sarvam keys to server-only `backend/.env` and routed all AI/STT/Translation/Vision/Twilio requests through `aiProxyClient.ts`. Verified 0 secrets in `src/`, `dist/`, and Android assets via `npm run security:check`. |
| **AUD-006** | **P1** | Emergency Contact Validation | `src/modules/safety/ContactsConfig.tsx:13-29`, `twilioSmsService.ts:76-88` | **No phone/duplicate validation**: `ContactsConfig` accepts any non-empty string (e.g., `"abc"`, `"12"`), allows duplicate numbers, and does not normalize or warn about missing country codes. |
| **AUD-007** | **P1** | WebView & Manifest Security | `MainActivity.java:51-60`, `AndroidManifest.xml:5-6, 63` | **Over-permissive WebView & Manifest**: `MainActivity` auto-grants `request.grant(request.getResources())` without checking origin or allowed resources; `AndroidManifest.xml` has `android:allowBackup="true"`, `android:usesCleartextTraffic="true"` globally (no longer needed for `https://tirtha.onrender.com`), and unused `READ_PHONE_STATE` permission. |
| **AUD-008** | **P1** | Sensitive Local Storage | `src/services/storageService.ts:1-167`, `src/App.tsx:39-45` | **Plaintext `localStorage` for PII/SOS history**: User profile, emergency contacts, and SOS history (with GPS coordinates) are stored unencrypted in `localStorage` without schema versioning or validation/sanitization on parse. |
| **AUD-009** | **P1** | Location Quality & Freshness | `src/services/locationService.ts:15-45` | **No coordinate validation, age, or accuracy warning**: `getCurrentLocation` accepts 30s-old cached positions without recording `timestamp` or checking `Number.isFinite(lat/lng)`, and `AppContext` reuses potentially stale `locationData` without checking age. |
| **AUD-010** | **P1** | Fall Detection Algorithm | `src/services/sensorService.ts:81-100` | **Single-sample peak magnitude**: Triggers on a single `DeviceMotionEvent` sample exceeding `15–24 m/s²` with no free-fall + impact + post-impact stillness/orientation pipeline, causing false positives from normal phone handling. |
| **AUD-011** | **P1** | Zero Automated Tests | `package.json:6-11` | **No unit/integration/E2E test suite**: Only `ExampleUnitTest.java` template exists; zero TypeScript/Vitest tests for SOS FSM, contact validation, location, fall detection, speech parsing, or storage migration. |
| **AUD-012** | **P2** | AI / Translation Timeouts | `src/services/translationService.ts:34-83`, `hearassistAiService.ts:27-73`, `signLanguageService.ts:213-246` | **Missing `AbortController` timeouts**: `fetch()` calls in `translationService`, `hearassistAiService`, and `signLanguageService` can hang indefinitely on poor mobile networks and retry all 9–14 keys sequentially. |
| **AUD-013** | **P2** | React Error Boundary & Accessibility | `src/App.tsx:82-88`, `CountdownModal.tsx:36-158`, `SafetyView.tsx` | **No top-level React ErrorBoundary**; `CountdownModal` lacks `role="alertdialog"`, `aria-modal="true"`, and `aria-live="assertive"` for TalkBack countdown announcements. |
| **AUD-014** | **P2** | Duplicate & Unoptimized Assets | `public/logo.png`, `public/logoo.png`, `logoo.png`, `public/images/*.gif` | **Duplicate 1.27 MB `logoo.png` files** in `public/` and repo root (~2.54 MB wasted), plus ~20 MB of GIFs and ~29 MB of dual MediaPipe WASM files inflating APK size. |
| **AUD-015** | **P3** | Android Package Namespace Mismatch | `android/app/build.gradle:4-7` | `namespace` is `com.aitam.hearassist` while `applicationId` is `com.pscmr.hearassist` (cosmetic/build-time safe, keep Java package consistent unless refactoring all Java imports). |

---

## 3. Detailed Breakdown of P0 Issues (First Repair Target)

### AUD-001: Fake SOS Success & Missing Explicit Delivery States
- **Root Cause**: `twilioSmsService.ts` returns `{ success: true, dispatchMethod: 'simulation' }` in Path D and `{ success: true, dispatchMethod: 'native_bridge' }` in Path C (`sms:` URI). `AppContext.tsx` and `CountdownModal.tsx` treat both as `'sent'`.
- **Expected Behaviour**: Explicit delivery states (`QUEUED`, `SENDING`, `ACCEPTED`, `DELIVERED`, `COMPOSER_OPENED`, `FAILED`, `CANCELLED`, `UNKNOWN`). `DELIVERED` only when an actual delivery `BroadcastReceiver` confirms carrier delivery; `ACCEPTED` when `SmsManager` `sentIntent` returns `Activity.RESULT_OK` or Twilio returns `201` (`queued`/`accepted`); `COMPOSER_OPENED` when `sms:` URI opens the messaging app; `FAILED` when no live transport succeeds (never fake `success: true`).
- **Tests Needed**: Unit tests for `twilioSmsService` across DirectSms accepted/delivered/failed, Twilio 201/error, `sms:` composer opened, and unavailable/offline failure.

### AUD-002: `DirectSmsPlugin.java` Lacks `PendingIntent` Sent/Delivery Reporting
- **Root Cause**: `sendTextMessage` / `sendMultipartTextMessage` pass `null, null` for `sentIntent` and `deliveryIntent` and resolve immediately.
- **Expected Behaviour**: Validate phone number and message; use `PendingIntent` + `BroadcastReceiver` (`ACTION_SMS_SENT` and `ACTION_SMS_DELIVERED`) with a bounded timeout to return real `deliveryState` (`ACCEPTED` / `DELIVERED` / `FAILED` with error code) and resolve/reject truthfully; support `SmsManager.createForSubscriptionId` on API 31+ if default `getSystemService` has no subscription.

### AUD-003: `SosBackgroundService.java` Immediate Unconfirmed SMS
- **Root Cause**: Fires SMS immediately on a single raw accelerometer sample `> threshold` with `null` `PendingIntent`s and no user-visible confirmation/cancel window or accuracy/staleness check on `LocationManager`.
- **Expected Behaviour**: Require sustained impact + stillness/multi-sample verification before triggering; check `loc.getTime()` age and `loc.getAccuracy()`; use `PendingIntent` sent tracking; enforce idempotency/cooldown; post truthful notification reflecting `ACCEPTED` vs `FAILED` (or permission required).

### AUD-004: SOS Countdown & Duplicate Dispatch Prevention
- **Root Cause**: `triggerSosCountdown` can be re-invoked while `'countdown'`/`'sending'` is active; `800ms` `setTimeout` in `possible_emergency` is not tracked in a ref for cancellation; `dispatchEmergencyAlert` has no `inFlightRef` or unique `eventId`.
- **Expected Behaviour**: Generate unique `eventId` per SOS trigger; guard against overlapping countdowns or concurrent dispatches; cancel pending `possible_emergency` timer on `cancelSosCountdown()`; persist pending/active dispatch audit record.
