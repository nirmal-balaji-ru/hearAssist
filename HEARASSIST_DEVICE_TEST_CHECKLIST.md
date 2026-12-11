# HEARASSIST — PHYSICAL ANDROID DEVICE TEST HARNESS & CHECKLIST

**Device Under Test:** `NOT TESTED — Record actual model (e.g., Pixel 7 / Redmi Note 13)`  
**Android Version / API Level:** `NOT TESTED — Record Android 12/13/14/15`  
**Build Tested:** `com.pscmr.hearassist` v1.0 (`app-debug.apk` or signed release APK)

---

## Pre-Test Setup (Consented Test Contacts Only)
1. Connect physical device via USB Debugging (`adb devices` must show `device`).
2. Install APK: `adb install -r "android\app\build\outputs\apk\debug\app-debug.apk"`.
3. Add **only consented test numbers** in Safety Net → Emergency Contacts. Never send test SOS alerts to emergency helplines or non-consenting contacts.

---

## Test Matrix (Mark VERIFIED / FAILED / BLOCKED after running on device)

| # | Category | Test Procedure | Expected Result | Status |
|---|---|---|---|---|
| 1 | Permissions | Launch app; deny `SEND_SMS`, then trigger SOS | Rejects cleanly with permission-denied message; never reports `ACCEPTED`/`DELIVERED` | **NOT TESTED** |
| 2 | Permissions | Grant `CAMERA`, `RECORD_AUDIO`, `ACCESS_FINE_LOCATION`, `SEND_SMS`, `POST_NOTIFICATIONS` | All permissions granted; Safety Net shows persistent notification | **NOT TESTED** |
| 3 | Single / Dual SIM | Trigger SOS to 1 valid consented number (>160 chars multipart SMS) | Carrier `ACTION_SMS_SENT` resolves `ACCEPTED`; recipient receives full multipart text | **NOT TESTED** |
| 4 | Delivery Receipt | Wait for carrier delivery report on recipient handset | UI upgrades `ACCEPTED` → `DELIVERED` via `smsDeliveryStatus` listener | **NOT TESTED** |
| 5 | No SIM / Airplane | Enable Airplane mode; trigger SOS | `DirectSmsPlugin` maps `RESULT_ERROR_RADIO_OFF` / `NO_SERVICE` → `FAILED` | **NOT TESTED** |
| 6 | Multiple Recipients | Add 1 valid + 1 unreachable/invalid number; trigger SOS | `recipientResults` tracks per-contact outcome independently | **NOT TESTED** |
| 7 | Countdown Cancel | Trigger SOS, tap `I'm Safe - Cancel` at 2s | Countdown stops; no SMS sent; history logs `CANCELLED` | **NOT TESTED** |
| 8 | Process Death | Trigger SOS countdown or dispatch, force-kill via `adb shell am force-stop com.pscmr.hearassist`, relaunch | History logs `CANCELLED` (if countdown) or `UNKNOWN` (if sending); does NOT auto-resend duplicate | **NOT TESTED** |
| 9 | Background & Lock | Arm Safety Net, lock screen (`adb shell input keyevent 26`), wait 5 min, shake firmly | `SosBackgroundService` remains alive; triggers only on 2-stage impact | **NOT TESTED** |
| 10 | Reboot | Arm Safety Net, reboot device (`adb reboot`), unlock | `BootCompletedReceiver` attempts restart within Android 12–14+ FGS rules (no crash, no false SOS) | **NOT TESTED** |
| 11 | GPS & Location | Disable GPS; trigger SOS | Uses network fallback or sends explicit `GPS Coordinates: Unavailable` without blocking SOS | **NOT TESTED** |
| 12 | Mic & STT | Open Communicate tab with `VITE_API_BASE_URL` configured; speak sentence | Transcribes via backend proxy or WebSpeech; shows clear error when offline | **NOT TESTED** |
