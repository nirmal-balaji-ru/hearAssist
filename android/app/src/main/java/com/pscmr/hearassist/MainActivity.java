package com.pscmr.hearassist;

import android.Manifest;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.BridgeWebViewClient;

import java.util.ArrayList;
import java.util.List;

public class MainActivity extends BridgeActivity {
    private static final int SYSTEM_PERMISSIONS_CODE = 200;
    private static final int CAMERA_PERMISSION_CODE = 201;
    private PermissionRequest pendingVideoPermissionRequest = null;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(DirectSmsPlugin.class);
        registerPlugin(ExternalLauncherPlugin.class);
        registerPlugin(BackgroundSosPlugin.class);
        registerPlugin(SecureStoragePlugin.class);
        registerPlugin(NativeSpeechPlugin.class);
        super.onCreate(savedInstanceState);

        // 1. Request GPS, Microphone, SMS & Notifications on App Launch (Camera is requested on-demand when user enables it)
        List<String> needed = new ArrayList<>();
        String[] requiredPerms = new String[]{
            Manifest.permission.RECORD_AUDIO,
            Manifest.permission.MODIFY_AUDIO_SETTINGS,
            Manifest.permission.SEND_SMS,
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION
        };
        for (String perm : requiredPerms) {
            if (ContextCompat.checkSelfPermission(this, perm) != PackageManager.PERMISSION_GRANTED) {
                needed.add(perm);
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS);
        }
        if (!needed.isEmpty()) {
            ActivityCompat.requestPermissions(this, needed.toArray(new String[0]), SYSTEM_PERMISSIONS_CODE);
        }

        // 2. Scope WebView permission grants & block untrusted main-frame/proxy navigation
        if (this.bridge != null && this.bridge.getWebView() != null) {
            this.bridge.getWebView().setWebViewClient(new BridgeWebViewClient(this.bridge) {
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    Uri url = request != null ? request.getUrl() : null;
                    if (url != null && "sms".equalsIgnoreCase(url.getScheme())) {
                        try {
                            Intent smsIntent = new Intent(Intent.ACTION_SENDTO, url);
                            startActivity(smsIntent);
                            return true;
                        } catch (Exception ignored) {
                            return true;
                        }
                    }
                    if (url != null && request.isForMainFrame() && !isTrustedAppUrl(url)) {
                        return true; // Block untrusted external/proxy main-frame navigation inside privileged WebView
                    }
                    return super.shouldOverrideUrlLoading(view, request);
                }
            });

            this.bridge.getWebView().setWebChromeClient(new BridgeWebChromeClient(this.bridge) {
                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    if (request == null || request.getOrigin() == null) {
                        if (request != null) request.deny();
                        return;
                    }
                    String originHost = request.getOrigin().getHost();
                    boolean isLocalAppOrigin = "localhost".equalsIgnoreCase(originHost)
                        || "127.0.0.1".equals(originHost)
                        || "file".equalsIgnoreCase(request.getOrigin().getScheme());
                    if (!isLocalAppOrigin) {
                        request.deny();
                        return;
                    }
                    List<String> allowed = new ArrayList<>();
                    boolean needsCameraPerm = false;
                    for (String res : request.getResources()) {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                            allowed.add(res);
                        } else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                            allowed.add(res);
                            if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                                needsCameraPerm = true;
                            }
                        }
                    }
                    if (allowed.isEmpty()) {
                        request.deny();
                        return;
                    }
                    if (needsCameraPerm) {
                        pendingVideoPermissionRequest = request;
                        ActivityCompat.requestPermissions(
                            MainActivity.this,
                            new String[]{Manifest.permission.CAMERA},
                            CAMERA_PERMISSION_CODE
                        );
                        return;
                    }
                    runOnUiThread(() -> request.grant(allowed.toArray(new String[0])));
                }
            });
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == CAMERA_PERMISSION_CODE && pendingVideoPermissionRequest != null) {
            PermissionRequest req = pendingVideoPermissionRequest;
            pendingVideoPermissionRequest = null;
            boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            runOnUiThread(() -> {
                if (granted) {
                    req.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                } else {
                    req.deny();
                }
            });
        }
    }

    static boolean isTrustedAppUrl(Uri url) {
        return url != null && isTrustedAppUrlString(url.toString());
    }

    static boolean isTrustedAppUrlString(String urlString) {
        if (urlString == null || urlString.trim().isEmpty()) return false;
        try {
            java.net.URI uri = java.net.URI.create(urlString.trim());
            String path = uri.getPath();
            if (path != null && path.startsWith("/_capacitor_http_interceptor_")) {
                return false;
            }
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if ("file".equalsIgnoreCase(scheme)) return true;
            return ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))
                && ("localhost".equalsIgnoreCase(host) || "127.0.0.1".equalsIgnoreCase(host));
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        SharedPreferences prefs = getSharedPreferences(SosBackgroundService.PREFS_NAME, MODE_PRIVATE);
        prefs.edit().putBoolean(SosBackgroundService.KEY_APP_FOREGROUND, true).apply();
    }

    @Override
    public void onPause() {
        SharedPreferences prefs = getSharedPreferences(SosBackgroundService.PREFS_NAME, MODE_PRIVATE);
        prefs.edit().putBoolean(SosBackgroundService.KEY_APP_FOREGROUND, false).apply();
        super.onPause();
    }
}
