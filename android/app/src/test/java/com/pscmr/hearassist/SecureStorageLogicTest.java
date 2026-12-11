package com.pscmr.hearassist;

import org.junit.Test;
import java.nio.charset.StandardCharsets;
import static org.junit.Assert.*;

public class SecureStorageLogicTest {
    @Test
    public void packAndExtractIvCiphertext_preservesExactBytes() {
        byte[] iv = new byte[]{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12};
        byte[] cipher = "encrypted-payload".getBytes(StandardCharsets.UTF_8);

        byte[] packed = SecureStoragePlugin.packIvAndCiphertext(iv, cipher);
        assertEquals(29, packed.length);
        assertArrayEquals(iv, SecureStoragePlugin.extractIv(packed));
        assertArrayEquals(cipher, SecureStoragePlugin.extractCiphertext(packed));
    }
}
