package com.pscmr.hearassist;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;

/**
 * Restarts SosBackgroundService after device reboot when Safety Net is armed and contacts exist.
 * Catches ForegroundServiceStartNotAllowedException on Android 12+/14+ if OS restricts boot FGS.
 */
public class BootCompletedReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) {
            return;
        }

        SharedPreferences prefs = context.getSharedPreferences(SosBackgroundService.PREFS_NAME, Context.MODE_PRIVATE);
        boolean armed = prefs.getBoolean(SosBackgroundService.KEY_ARMED, false);
        String contactsJson = prefs.getString(SosBackgroundService.KEY_CONTACTS, "[]");

        boolean hasContacts = false;
        try {
            JSONArray arr = new JSONArray(contactsJson);
            hasContacts = arr.length() > 0;
        } catch (Exception ignored) {
        }

        if (!armed || !hasContacts) {
            return;
        }

        Intent serviceIntent = new Intent(context, SosBackgroundService.class);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(serviceIntent);
            } else {
                context.startService(serviceIntent);
            }
        } catch (Exception ignored) {
            // Android 14+ may restrict specialUse FGS launch from BOOT_COMPLETED without user interaction
        }
    }
}
