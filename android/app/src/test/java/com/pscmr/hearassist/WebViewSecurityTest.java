package com.pscmr.hearassist;

import org.junit.Test;
import static org.junit.Assert.*;

/**
 * Regression tests for GHSA-rvm3-566m-v7fv defense-in-depth and WebView origin scoping.
 */
public class WebViewSecurityTest {
    @Test
    public void isTrustedAppUrlString_allowsLocalAppOriginsOnly() {
        assertTrue(MainActivity.isTrustedAppUrlString("http://localhost/index.html"));
        assertTrue(MainActivity.isTrustedAppUrlString("https://localhost/app"));
        assertTrue(MainActivity.isTrustedAppUrlString("http://127.0.0.1:5173/"));
        assertTrue(MainActivity.isTrustedAppUrlString("file:///android_asset/public/index.html"));
    }

    @Test
    public void isTrustedAppUrlString_blocksMaliciousRemoteAndInternalProxyPaths() {
        assertFalse(MainActivity.isTrustedAppUrlString("https://evil.example.com/phish"));
        assertFalse(MainActivity.isTrustedAppUrlString("http://localhost/_capacitor_http_interceptor_?u=https://evil.com"));
        assertFalse(MainActivity.isTrustedAppUrlString("javascript:alert(1)"));
        assertFalse(MainActivity.isTrustedAppUrlString(null));
    }
}
