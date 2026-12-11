# HEARASSIST — TEST REPORT (RELEASE CANDIDATE v1.1.0)

**Date:** 2026-12-12  
**Package:** `com.pscmr.hearassist` | **Version:** `1.1.0` (`versionCode 2`)

---

## 1. Automated Regression Results

| Check | Outcome | Details |
|---|---|---|
| `npm test` (`node --test tests/*.test.ts`) | **VERIFIED (27/27 PASS)** | `storageService.test.ts` (including `SecureStorage` primary store & scrubbing), backend proxy, SMS, fall dataset, location, contacts, and key-pool tests |
| `gradle testDebugUnitTest` | **VERIFIED (PASS)** | `ExampleUnitTest`, `DirectSmsAndFallLogicTest`, `WebViewSecurityTest`, `SecureStorageLogicTest` |
| `npm run lint` (`oxlint src`) | **VERIFIED (0 errors, 1 warning)** | 1 intentional Fast-Refresh warning (`useApp` export in `AppContext.tsx`); `BackgroundSos` extracted to `src/services/backgroundSosService.ts` |
| `npm run build` (`tsc -b && vite build`) | **VERIFIED (PASS)** | Main `index` bundle `431.65 kB` + lazy `vision_bundle` `153.52 kB`; `public/logo.png` compressed `1296 KB -> 101.5 KB` |
| `npm run security:check` | **VERIFIED (PASS)** | 0 exposed API secrets in `src/`, `dist/`, or Android web assets |
| `gradle assembleDebug` | **VERIFIED (PASS)** | `android/app/build/outputs/apk/debug/app-debug.apk` (`40.63 MB` / `42,606,452` bytes) |
| `gradle assembleRelease` (signed) | **VERIFIED (PASS)** | R8 minified, resource-shrunk (`36.01 MB` / `37,763,305` bytes), `apksigner verify` v2 `Verifies` |
| `gradle bundleRelease` (signed) | **VERIFIED (PASS)** | R8 minified signed AAB (`36.45 MB` / `38,223,789` bytes), `jarsigner -verify` exit code 0 |

---

## 2. Physical Device & Deployment Status

- **Physical Android Device Validation**: **NOT TESTED** (no device attached via `adb devices`; see [HEARASSIST_DEVICE_TEST_CHECKLIST.md](file:///c:/Users/nirma/OneDrive/Desktop/hearassist/HearAssist-404_Team_Name_Not_Found-/HEARASSIST_DEVICE_TEST_CHECKLIST.md)).
- **Backend Live Deployment (`VITE_API_BASE_URL`)**: **BLOCKED** (requires external HTTPS host).
- **Release Certificate Signing**: **VERIFIED** (signed via gitignored `android/hearassist-release.jks` + `android/keystore.properties`, RSA 2048-bit).
