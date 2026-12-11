package com.pscmr.hearassist;

import android.telephony.SmsManager;
import org.junit.Test;
import static org.junit.Assert.*;

public class DirectSmsAndFallLogicTest {
    @Test
    public void normalizePhone_preservesPlusAndStripsFormatting() {
        assertEquals("+919876543210", DirectSmsPlugin.normalizePhone("+91 98765-43210"));
        assertEquals("5551234567", DirectSmsPlugin.normalizePhone("(555) 123-4567"));
        assertEquals("", DirectSmsPlugin.normalizePhone("   "));
    }

    @Test
    public void isValidPhone_validatesDigitLength() {
        assertTrue(DirectSmsPlugin.isValidPhone("+919876543210"));
        assertTrue(DirectSmsPlugin.isValidPhone("9876543210"));
        assertFalse(DirectSmsPlugin.isValidPhone("12345"));
        assertFalse(DirectSmsPlugin.isValidPhone("1234567890123456"));
        assertFalse(DirectSmsPlugin.isValidPhone(""));
    }

    @Test
    public void mapSmsErrorCode_returnsReadableMessages() {
        assertTrue(DirectSmsPlugin.mapSmsErrorCode(SmsManager.RESULT_ERROR_NO_SERVICE).contains("No cellular service"));
        assertTrue(DirectSmsPlugin.mapSmsErrorCode(SmsManager.RESULT_ERROR_RADIO_OFF).contains("Airplane mode"));
        assertTrue(DirectSmsPlugin.mapSmsErrorCode(999).contains("999"));
    }
}
