package com.pscmr.hearassist;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.UnrecoverableKeyException;
import java.util.Arrays;

import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Native Android Keystore-backed AES-256-GCM encrypted storage for sensitive HearAssist data
 * (emergency contacts, user profile, SOS history). Keys never leave the Android Keystore.
 */
@CapacitorPlugin(name = "SecureStorage")
public class SecureStoragePlugin extends Plugin {
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "hearassist_vault_v1";
    private static final String PREFS_NAME = "HearAssistSecureVault";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_IV_LENGTH = 12;
    private static final int GCM_TAG_BITS = 128;

    private SecretKey getOrCreateSecretKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance(ANDROID_KEYSTORE);
        keyStore.load(null);

        if (keyStore.containsAlias(KEY_ALIAS)) {
            try {
                KeyStore.Entry entry = keyStore.getEntry(KEY_ALIAS, null);
                if (entry instanceof KeyStore.SecretKeyEntry) {
                    return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
                }
            } catch (UnrecoverableKeyException e) {
                throw new KeyPermanentlyInvalidatedException("Keystore entry unrecoverable");
            }
        }

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            throw new IllegalStateException("Android Keystore AES-GCM requires API 23+");
        }

        KeyGenerator keyGenerator = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES,
            ANDROID_KEYSTORE
        );
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build();
        keyGenerator.init(spec);
        return keyGenerator.generateKey();
    }

    static byte[] packIvAndCiphertext(byte[] iv, byte[] ciphertext) {
        byte[] combined = new byte[iv.length + ciphertext.length];
        System.arraycopy(iv, 0, combined, 0, iv.length);
        System.arraycopy(ciphertext, 0, combined, iv.length, ciphertext.length);
        return combined;
    }

    static byte[] extractIv(byte[] combined) {
        return Arrays.copyOfRange(combined, 0, GCM_IV_LENGTH);
    }

    static byte[] extractCiphertext(byte[] combined) {
        return Arrays.copyOfRange(combined, GCM_IV_LENGTH, combined.length);
    }

    @PluginMethod
    public void setItem(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (key == null || key.trim().isEmpty() || value == null) {
            call.reject("key and value are required");
            return;
        }

        try {
            SecretKey secretKey = getOrCreateSecretKey();
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, secretKey);
            byte[] iv = cipher.getIV();
            byte[] ciphertext = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            String encoded = Base64.encodeToString(packIvAndCiphertext(iv, ciphertext), Base64.NO_WRAP);

            SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            boolean committed = prefs.edit().putString(key, encoded).commit();

            JSObject ret = new JSObject();
            ret.put("saved", committed);
            call.resolve(ret);
        } catch (KeyPermanentlyInvalidatedException e) {
            call.reject("KEYSTORE_INVALIDATED: Hardware keystore key was invalidated");
        } catch (Exception e) {
            call.reject("Failed to encrypt secure item: " + e.getMessage());
        }
    }

    @PluginMethod
    public void getItem(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.trim().isEmpty()) {
            call.reject("key is required");
            return;
        }

        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String encoded = prefs.getString(key, null);
        if (encoded == null) {
            JSObject ret = new JSObject();
            ret.put("value", (Object) null);
            ret.put("found", false);
            call.resolve(ret);
            return;
        }

        try {
            byte[] combined = Base64.decode(encoded, Base64.NO_WRAP);
            if (combined.length <= GCM_IV_LENGTH) {
                call.reject("CORRUPT_CIPHERTEXT");
                return;
            }
            SecretKey secretKey = getOrCreateSecretKey();
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, secretKey, new GCMParameterSpec(GCM_TAG_BITS, extractIv(combined)));
            byte[] plain = cipher.doFinal(extractCiphertext(combined));

            JSObject ret = new JSObject();
            ret.put("value", new String(plain, StandardCharsets.UTF_8));
            ret.put("found", true);
            call.resolve(ret);
        } catch (KeyPermanentlyInvalidatedException | UnrecoverableKeyException | AEADBadTagException e) {
            call.reject("KEYSTORE_INVALIDATED: Unable to decrypt stored data");
        } catch (Exception e) {
            call.reject("Failed to decrypt secure item: " + e.getMessage());
        }
    }

    @PluginMethod
    public void removeItem(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.trim().isEmpty()) {
            call.reject("key is required");
            return;
        }
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().remove(key).apply();
        JSObject ret = new JSObject();
        ret.put("removed", true);
        call.resolve(ret);
    }
}
