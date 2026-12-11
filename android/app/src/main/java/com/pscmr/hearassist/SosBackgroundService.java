package com.pscmr.hearassist;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.Location;
import android.location.LocationManager;
import android.os.Build;
import android.os.IBinder;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.telephony.SmsManager;
import android.telephony.SubscriptionManager;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

public class SosBackgroundService extends Service implements SensorEventListener {

    public static final String PREFS_NAME = "HearAssistBgPrefs";
    public static final String KEY_CONTACTS = "contacts_json";
    public static final String KEY_ARMED = "is_armed";
    public static final String KEY_SENSITIVITY = "sensitivity";
    public static final String KEY_APP_FOREGROUND = "app_foreground";

    private static final String CHANNEL_ID = "hearassist_bg_sos_channel";
    private static final int FG_NOTIFICATION_ID = 4041;
    private static final int ALERT_NOTIFICATION_ID = 4042;

    private SensorManager sensorManager;
    private Sensor accelerometer;
    private long lastSosTimeMs = 0;
    private long lastFreeFallMs = 0;
    private long lastImpactSpikeMs = 0;
    private int impactSpikeCount = 0;

    @Override
    public void onCreate() {
        super.onCreate();
        // Prevent any unintended immediate SOS upon boot/service start
        lastSosTimeMs = System.currentTimeMillis();
        createNotificationChannel();
        sensorManager = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        if (sensorManager != null) {
            accelerometer = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        if (!prefs.getBoolean(KEY_ARMED, false)) {
            stopSelf();
            return START_NOT_STICKY;
        }

        Notification notification = buildForegroundNotification(
                "HearAssist Safety Net Active",
                "Monitoring shake/impact SOS in background"
        );

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                    FG_NOTIFICATION_ID,
                    notification,
                    android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            );
        } else {
            startForeground(FG_NOTIFICATION_ID, notification);
        }

        if (sensorManager != null && accelerometer != null) {
            sensorManager.unregisterListener(this);
            sensorManager.registerListener(this, accelerometer, SensorManager.SENSOR_DELAY_NORMAL);
        }

        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        prefs.edit().putBoolean(KEY_APP_FOREGROUND, false).apply();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        if (sensorManager != null) {
            sensorManager.unregisterListener(this);
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (event.sensor.getType() != Sensor.TYPE_ACCELEROMETER) return;

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        if (!prefs.getBoolean(KEY_ARMED, true)) return;
        if (prefs.getBoolean(KEY_APP_FOREGROUND, false)) return; // Foreground WebView handles countdown when app is open

        float x = event.values[0];
        float y = event.values[1];
        float z = event.values[2];
        double magnitude = Math.sqrt(x * x + y * y + z * z);

        String sensitivity = prefs.getString(KEY_SENSITIVITY, "medium");
        double threshold = getThreshold(sensitivity);
        int requiredSpikes = "high".equals(sensitivity) ? 2 : 3;
        long now = System.currentTimeMillis();

        // Track brief free-fall (< 4.5 m/s^2) to pair with impact
        if (magnitude < 4.5) {
            lastFreeFallMs = now;
        }

        // 150ms debounce prevents one short bump/change from counting as multiple spikes
        if (magnitude > threshold) {
            long sinceLastSpike = now - lastImpactSpikeMs;
            if (lastImpactSpikeMs > 0 && sinceLastSpike < 150) {
                return;
            }
            boolean hadRecentFreeFall = (now - lastFreeFallMs) <= 1000;
            if (lastImpactSpikeMs > 0 && sinceLastSpike <= 1200) {
                impactSpikeCount++;
            } else {
                impactSpikeCount = 1;
            }
            lastImpactSpikeMs = now;

            if ((hadRecentFreeFall || impactSpikeCount >= requiredSpikes) && (now - lastSosTimeMs > 20000)) {
                lastSosTimeMs = now;
                impactSpikeCount = 0;
                triggerBackgroundSos(prefs);
            }
        }
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {
        // Not needed
    }

    private double getThreshold(String sensitivity) {
        if ("low".equals(sensitivity)) return 32.0;
        if ("high".equals(sensitivity)) return 21.5;
        return 26.0;
    }

    private void triggerBackgroundSos(SharedPreferences prefs) {
        String contactsJson = prefs.getString(KEY_CONTACTS, "[]");
        ArrayList<String> phones = new ArrayList<>();
        try {
            JSONArray arr = new JSONArray(contactsJson);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.getJSONObject(i);
                String rawPhone = obj.optString("phone", "").trim();
                boolean hasPlus = rawPhone.startsWith("+");
                String digits = rawPhone.replaceAll("\\D", "");
                if (digits.length() >= 7 && digits.length() <= 15) {
                    phones.add(hasPlus ? ("+" + digits) : digits);
                }
            }
        } catch (Exception ignored) {
        }

        if (phones.isEmpty()) return;

        if (ContextCompat.checkSelfPermission(this, Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) {
            postAlertNotification("SOS Triggered (Permission Needed)", "Grant SMS permission in HearAssist to send background SOS.");
            return;
        }

        vibrateAlert();
        String smsBody = buildEmergencySmsBody();

        SmsManager smsManager = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            int subId = SubscriptionManager.getDefaultSmsSubscriptionId();
            smsManager = getSystemService(SmsManager.class);
            if (smsManager != null && subId != SubscriptionManager.INVALID_SUBSCRIPTION_ID) {
                smsManager = smsManager.createForSubscriptionId(subId);
            }
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            smsManager = getSystemService(SmsManager.class);
        } else {
            smsManager = SmsManager.getDefault();
        }

        if (smsManager == null) {
            postAlertNotification("Background SOS Failed", "SMS service is unavailable on this device.");
            return;
        }

        final String action = "com.pscmr.hearassist.BG_SMS_SENT." + UUID.randomUUID();
        final AtomicInteger remaining = new AtomicInteger(phones.size());
        final AtomicInteger acceptedCount = new AtomicInteger(0);
        final AtomicInteger failedCount = new AtomicInteger(0);

        BroadcastReceiver sentReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (getResultCode() == Activity.RESULT_OK) {
                    acceptedCount.incrementAndGet();
                } else {
                    failedCount.incrementAndGet();
                }
                if (remaining.decrementAndGet() <= 0) {
                    try {
                        unregisterReceiver(this);
                    } catch (Exception ignored) {
                    }
                    int ok = acceptedCount.get();
                    if (ok > 0) {
                        postAlertNotification(
                            "Emergency SOS Accepted (Background)",
                            "Carrier accepted SIM SMS for " + ok + "/" + phones.size() + " contact(s)."
                        );
                    } else {
                        postAlertNotification(
                            "Background SOS Failed",
                            "Carrier rejected emergency SMS (" + failedCount.get() + " failed). Open app to retry."
                        );
                    }
                }
            }
        };

        try {
            ContextCompat.registerReceiver(this, sentReceiver, new IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED);
        } catch (Exception e) {
            postAlertNotification("Background SOS Failed", "Unable to register SMS status receiver.");
            return;
        }

        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }

        for (int idx = 0; idx < phones.size(); idx++) {
            String phone = phones.get(idx);
            try {
                PendingIntent sentPi = PendingIntent.getBroadcast(
                    this, idx, new Intent(action).setPackage(getPackageName()), piFlags
                );
                if (smsBody.length() > 160) {
                    ArrayList<String> parts = smsManager.divideMessage(smsBody);
                    ArrayList<PendingIntent> sentIntents = new ArrayList<>();
                    for (int p = 0; p < parts.size(); p++) {
                        sentIntents.add(p == 0 ? sentPi : null);
                    }
                    smsManager.sendMultipartTextMessage(phone, null, parts, sentIntents, null);
                } else {
                    smsManager.sendTextMessage(phone, null, smsBody, sentPi, null);
                }
            } catch (Exception e) {
                failedCount.incrementAndGet();
                if (remaining.decrementAndGet() <= 0) {
                    try { unregisterReceiver(sentReceiver); } catch (Exception ignored) {}
                }
            }
        }
    }

    private String buildEmergencySmsBody() {
        String timeStr = new SimpleDateFormat("dd/MM/yyyy hh:mm:ss a", Locale.getDefault()).format(new Date());
        String locPart = "GPS Coordinates: Unavailable";

        try {
            boolean hasFine = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
            boolean hasCoarse = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
            if (hasFine || hasCoarse) {
                LocationManager lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
                if (lm != null) {
                    Location gps = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER);
                    Location net = lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER);
                    Location loc = (gps != null && (net == null || gps.getTime() >= net.getTime())) ? gps : net;
                    if (loc != null) {
                        double lat = loc.getLatitude();
                        double lng = loc.getLongitude();
                        long ageMinutes = Math.max(0, (System.currentTimeMillis() - loc.getTime()) / 60000L);
                        String staleTag = ageMinutes > 5 ? " (last known " + ageMinutes + "m ago)" : "";
                        String accTag = loc.hasAccuracy() ? ("\n- Accuracy: ~" + Math.round(loc.getAccuracy()) + "m" + staleTag) : "";
                        locPart = "GPS Coordinates:\n- Latitude: " + lat +
                                "\n- Longitude: " + lng + accTag +
                                "\n- Google Maps: https://www.google.com/maps?q=" + lat + "," + lng;
                    }
                }
            } else {
                locPart = "GPS Coordinates: Unavailable (Location permission revoked or not granted)";
            }
        } catch (Exception ignored) {
        }

        return "[HELP NEEDED] - HearAssist Background SOS!\n" +
                "Impact/Shake emergency detected while app was in background.\n\n" +
                locPart + "\n\nTime: " + timeStr;
    }

    private void vibrateAlert() {
        try {
            Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (v == null || !v.hasVibrator()) return;
            long[] pattern = {0, 600, 150, 600, 150, 800};
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                v.vibrate(VibrationEffect.createWaveform(pattern, -1));
            } else {
                v.vibrate(pattern, -1);
            }
        } catch (Exception ignored) {
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "HearAssist Background Safety Net",
                    NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Keeps Shake SOS monitoring active when HearAssist is in the background.");
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.createNotificationChannel(channel);
            }
        }
    }

    private Notification buildForegroundNotification(String title, String content) {
        Intent launchIntent = new Intent(this, MainActivity.class);
        PendingIntent pendingIntent = PendingIntent.getActivity(
                this,
                0,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setContentTitle(title)
                .setContentText(content)
                .setSmallIcon(android.R.drawable.ic_dialog_alert)
                .setOngoing(true)
                .setContentIntent(pendingIntent)
                .build();
    }

    private void postAlertNotification(String title, String content) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setContentTitle(title)
                .setContentText(content)
                .setSmallIcon(android.R.drawable.ic_dialog_alert)
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH);

        nm.notify(ALERT_NOTIFICATION_ID, builder.build());
    }
}
