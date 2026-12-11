package com.pscmr.hearassist;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;

@CapacitorPlugin(name = "BackgroundSos")
public class BackgroundSosPlugin extends Plugin {

    @PluginMethod
    public void isIgnoringBatteryOptimizations(PluginCall call) {
        Context ctx = getContext();
        boolean ignoring = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            ignoring = pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
        }
        JSObject ret = new JSObject();
        ret.put("ignoring", ignoring);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestBatteryOptimizationExemption(PluginCall call) {
        Context ctx = getContext();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            JSObject ret = new JSObject();
            ret.put("opened", false);
            call.resolve(ret);
            return;
        }
        try {
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + ctx.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Unable to open battery optimization settings: " + e.getMessage());
        }
    }

    @PluginMethod
    public void syncConfig(PluginCall call) {
        String contactsJson = call.getString("contactsJson", "[]");
        boolean armed = Boolean.TRUE.equals(call.getBoolean("armed", true));
        String sensitivity = call.getString("sensitivity", "medium");

        Context ctx = getContext();
        SharedPreferences prefs = ctx.getSharedPreferences(SosBackgroundService.PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
                .putString(SosBackgroundService.KEY_CONTACTS, contactsJson)
                .putBoolean(SosBackgroundService.KEY_ARMED, armed)
                .putString(SosBackgroundService.KEY_SENSITIVITY, sensitivity)
                .apply();

        boolean hasContacts = false;
        try {
            JSONArray arr = new JSONArray(contactsJson);
            hasContacts = arr.length() > 0;
        } catch (Exception ignored) {
        }

        Intent serviceIntent = new Intent(ctx, SosBackgroundService.class);
        try {
            if (armed && hasContacts) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    ctx.startForegroundService(serviceIntent);
                } else {
                    ctx.startService(serviceIntent);
                }
            } else {
                ctx.stopService(serviceIntent);
            }
        } catch (Exception e) {
            call.reject("Failed to update background SOS service: " + e.getMessage());
            return;
        }

        JSObject ret = new JSObject();
        ret.put("active", armed && hasContacts);
        call.resolve(ret);
    }
}
