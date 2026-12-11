package com.pscmr.hearassist;

import android.Manifest;
import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.telephony.SmsManager;
import android.telephony.SubscriptionManager;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.PermissionState;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayList;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

@CapacitorPlugin(
    name = "DirectSms",
    permissions = {
        @Permission(strings = {Manifest.permission.SEND_SMS}, alias = "sms")
    }
)
public class DirectSmsPlugin extends Plugin {
    private static final long SEND_TIMEOUT_MS = 12000L;
    private static final long DELIVERY_LISTEN_WINDOW_MS = 60000L;

    @PluginMethod
    public void openSmsComposer(PluginCall call) {
        String phones = call.getString("phones", "");
        String message = call.getString("message", "");
        if (phones == null || phones.trim().isEmpty() || message == null || message.trim().isEmpty()) {
            call.reject("phones and message are required");
            return;
        }

        Context ctx = getContext();
        try {
            // Android's smsto: URI with Intent.ACTION_SENDTO opens the default SMS app cleanly
            Uri smsUri = Uri.parse("smsto:" + Uri.encode(phones.trim()));
            Intent smsIntent = new Intent(Intent.ACTION_SENDTO, smsUri);
            smsIntent.putExtra("sms_body", message);
            smsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

            if (smsIntent.resolveActivity(ctx.getPackageManager()) != null) {
                ctx.startActivity(smsIntent);
                JSObject ret = new JSObject();
                ret.put("opened", true);
                ret.put("method", "ACTION_SENDTO");
                call.resolve(ret);
                return;
            }
        } catch (Exception e) {
            // Fall through to share sheet if ACTION_SENDTO fails
        }

        try {
            Intent shareIntent = new Intent(Intent.ACTION_SEND);
            shareIntent.setType("text/plain");
            shareIntent.putExtra(Intent.EXTRA_TEXT, message);
            Intent chooser = Intent.createChooser(shareIntent, "Send Emergency SOS via");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(chooser);

            JSObject ret = new JSObject();
            ret.put("opened", true);
            ret.put("method", "SHARE_SHEET");
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Unable to open SMS composer or share sheet: " + e.getMessage());
        }
    }

    @PluginMethod
    public void sendDirectSms(PluginCall call) {
        String rawPhone = call.getString("phone");
        String message = call.getString("message");

        if (rawPhone == null || rawPhone.trim().isEmpty() || message == null || message.trim().isEmpty()) {
            call.reject("Phone number and non-empty message are required");
            return;
        }

        String normalizedPhone = normalizePhone(rawPhone);
        if (!isValidPhone(normalizedPhone)) {
            call.reject("Invalid phone number format");
            return;
        }

        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissionForAlias("sms", call, "smsPermissionCallback");
            return;
        }

        sendSmsInternal(normalizedPhone, message, call);
    }

    @PermissionCallback
    private void smsPermissionCallback(PluginCall call) {
        if (getPermissionState("sms") == PermissionState.GRANTED) {
            String rawPhone = call.getString("phone", "");
            String message = call.getString("message", "");
            String normalizedPhone = normalizePhone(rawPhone);
            if (!isValidPhone(normalizedPhone) || message.trim().isEmpty()) {
                call.reject("Invalid phone number or message");
                return;
            }
            sendSmsInternal(normalizedPhone, message, call);
        } else {
            call.reject("SEND_SMS permission denied by user");
        }
    }

    static String normalizePhone(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        boolean hasPlus = trimmed.startsWith("+");
        String digits = trimmed.replaceAll("\\D", "");
        if (digits.isEmpty()) return "";
        return hasPlus ? ("+" + digits) : digits;
    }

    static boolean isValidPhone(String normalizedPhone) {
        if (normalizedPhone == null) return false;
        String digitsOnly = normalizedPhone.replaceAll("\\D", "");
        return digitsOnly.length() >= 7 && digitsOnly.length() <= 15;
    }

    private SmsManager resolveSmsManager(Context ctx) {
        SmsManager smsManager = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            int subId = SubscriptionManager.getDefaultSmsSubscriptionId();
            smsManager = ctx.getSystemService(SmsManager.class);
            if (smsManager != null && subId != SubscriptionManager.INVALID_SUBSCRIPTION_ID) {
                smsManager = smsManager.createForSubscriptionId(subId);
            }
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            smsManager = ctx.getSystemService(SmsManager.class);
        } else {
            smsManager = SmsManager.getDefault();
        }
        return smsManager;
    }

    static String mapSmsErrorCode(int resultCode) {
        switch (resultCode) {
            case SmsManager.RESULT_ERROR_GENERIC_FAILURE:
                return "Carrier generic failure (check SIM balance/plan)";
            case SmsManager.RESULT_ERROR_RADIO_OFF:
                return "Cellular radio is turned off (Airplane mode)";
            case SmsManager.RESULT_ERROR_NULL_PDU:
                return "Null PDU encoding failure";
            case SmsManager.RESULT_ERROR_NO_SERVICE:
                return "No cellular service available";
            case SmsManager.RESULT_ERROR_LIMIT_EXCEEDED:
                return "SMS sending limit exceeded";
            default:
                return "SMS dispatch failed (code " + resultCode + ")";
        }
    }

    private void sendSmsInternal(String phone, String message, PluginCall call) {
        Context ctx = getContext();
        SmsManager smsManager = resolveSmsManager(ctx);
        if (smsManager == null) {
            call.reject("SMS service is unavailable on this device");
            return;
        }

        final String requestId = UUID.randomUUID().toString();
        final String messageId = "sim-" + requestId;
        final String sentAction = "com.pscmr.hearassist.SMS_SENT." + requestId;
        final String deliveredAction = "com.pscmr.hearassist.SMS_DELIVERED." + requestId;
        final ArrayList<String> parts = message.length() > 160
            ? smsManager.divideMessage(message)
            : null;
        final int totalParts = parts != null ? parts.size() : 1;

        final AtomicInteger remainingSent = new AtomicInteger(totalParts);
        final AtomicInteger remainingDelivered = new AtomicInteger(totalParts);
        final AtomicBoolean settled = new AtomicBoolean(false);
        final Handler handler = new Handler(Looper.getMainLooper());

        final BroadcastReceiver deliveredReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                int code = getResultCode();
                if (code != Activity.RESULT_OK) {
                    safeUnregister(ctx, this);
                    JSObject ev = new JSObject();
                    ev.put("messageId", messageId);
                    ev.put("phone", phone);
                    ev.put("deliveryState", "FAILED");
                    notifyListeners("smsDeliveryStatus", ev);
                    return;
                }
                if (remainingDelivered.decrementAndGet() <= 0) {
                    safeUnregister(ctx, this);
                    JSObject ev = new JSObject();
                    ev.put("messageId", messageId);
                    ev.put("phone", phone);
                    ev.put("deliveryState", "DELIVERED");
                    notifyListeners("smsDeliveryStatus", ev);
                }
            }
        };

        final BroadcastReceiver sentReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                int resultCode = getResultCode();
                if (resultCode != Activity.RESULT_OK) {
                    if (settled.compareAndSet(false, true)) {
                        handler.removeCallbacksAndMessages(null);
                        safeUnregister(ctx, this);
                        safeUnregister(ctx, deliveredReceiver);
                        call.reject(mapSmsErrorCode(resultCode));
                    }
                    return;
                }

                if (remainingSent.decrementAndGet() <= 0 && settled.compareAndSet(false, true)) {
                    safeUnregister(ctx, this);
                    JSObject ret = new JSObject();
                    ret.put("success", true);
                    ret.put("deliveryState", "ACCEPTED");
                    ret.put("messageId", messageId);
                    ret.put("parts", totalParts);
                    call.resolve(ret);
                }
            }
        };

        try {
            ContextCompat.registerReceiver(
                ctx,
                sentReceiver,
                new IntentFilter(sentAction),
                ContextCompat.RECEIVER_NOT_EXPORTED
            );
            ContextCompat.registerReceiver(
                ctx,
                deliveredReceiver,
                new IntentFilter(deliveredAction),
                ContextCompat.RECEIVER_NOT_EXPORTED
            );

            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                piFlags |= PendingIntent.FLAG_IMMUTABLE;
            }

            handler.postDelayed(() -> {
                if (settled.compareAndSet(false, true)) {
                    safeUnregister(ctx, sentReceiver);
                    safeUnregister(ctx, deliveredReceiver);
                    call.reject("SMS carrier confirmation timed out (delivery state UNKNOWN)");
                }
            }, SEND_TIMEOUT_MS);

            handler.postDelayed(() -> safeUnregister(ctx, deliveredReceiver), DELIVERY_LISTEN_WINDOW_MS);

            if (parts != null && parts.size() > 1) {
                ArrayList<PendingIntent> sentIntents = new ArrayList<>();
                ArrayList<PendingIntent> deliveryIntents = new ArrayList<>();
                for (int i = 0; i < parts.size(); i++) {
                    Intent sIntent = new Intent(sentAction).setPackage(ctx.getPackageName());
                    sentIntents.add(PendingIntent.getBroadcast(ctx, i, sIntent, piFlags));
                    Intent dIntent = new Intent(deliveredAction).setPackage(ctx.getPackageName());
                    deliveryIntents.add(PendingIntent.getBroadcast(ctx, i, dIntent, piFlags));
                }
                smsManager.sendMultipartTextMessage(phone, null, parts, sentIntents, deliveryIntents);
            } else {
                PendingIntent sentPi = PendingIntent.getBroadcast(
                    ctx, 0, new Intent(sentAction).setPackage(ctx.getPackageName()), piFlags
                );
                PendingIntent deliveryPi = PendingIntent.getBroadcast(
                    ctx, 0, new Intent(deliveredAction).setPackage(ctx.getPackageName()), piFlags
                );
                smsManager.sendTextMessage(phone, null, message, sentPi, deliveryPi);
            }
        } catch (Exception e) {
            if (settled.compareAndSet(false, true)) {
                handler.removeCallbacksAndMessages(null);
                safeUnregister(ctx, sentReceiver);
                safeUnregister(ctx, deliveredReceiver);
                call.reject("Failed to send direct SMS: " + e.getMessage());
            }
        }
    }

    private void safeUnregister(Context ctx, BroadcastReceiver receiver) {
        try {
            ctx.unregisterReceiver(receiver);
        } catch (Exception ignored) {
        }
    }
}
