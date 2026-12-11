import type { EmergencyContact } from '../types';

export interface ContactValidationResult {
  valid: boolean;
  normalizedPhone: string;
  error?: string;
}

/**
 * Normalizes a phone number for storage, deduplication, and SMS dispatch
 * while preserving a leading '+' country code if present.
 */
export function normalizePhoneNumber(raw: string): string {
  const trimmed = raw.trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';
  return hasPlus ? `+${digits}` : digits;
}

/**
 * Validates an emergency contact's name and phone number, checking format and duplicates.
 */
export function validateEmergencyContact(
  name: string,
  phone: string,
  existingContacts: EmergencyContact[]
): ContactValidationResult {
  const cleanName = name.trim();
  if (!cleanName) {
    return { valid: false, normalizedPhone: '', error: 'Contact name is required.' };
  }

  const normalizedPhone = normalizePhoneNumber(phone);
  const digitsOnly = normalizedPhone.replace(/\D/g, '');
  if (digitsOnly.length < 7 || digitsOnly.length > 15) {
    return {
      valid: false,
      normalizedPhone,
      error: 'Enter a valid phone number (7 to 15 digits, include country code if needed).',
    };
  }

  const isDuplicate = existingContacts.some(
    (c) => normalizePhoneNumber(c.phone) === normalizedPhone
  );
  if (isDuplicate) {
    return {
      valid: false,
      normalizedPhone,
      error: 'This phone number is already in your emergency contacts.',
    };
  }

  return { valid: true, normalizedPhone };
}

/**
 * Separates valid contacts from malformed ones so invalid entries are surfaced rather than silently dropped.
 */
export function partitionValidContacts(contacts: EmergencyContact[]): {
  valid: EmergencyContact[];
  invalid: EmergencyContact[];
} {
  const valid: EmergencyContact[] = [];
  const invalid: EmergencyContact[] = [];
  const seen = new Set<string>();

  for (const contact of contacts) {
    const normalized = normalizePhoneNumber(contact.phone);
    const digits = normalized.replace(/\D/g, '');
    if (digits.length >= 7 && digits.length <= 15 && !seen.has(normalized)) {
      seen.add(normalized);
      valid.push({ ...contact, phone: normalized });
    } else {
      invalid.push(contact);
    }
  }

  return { valid, invalid };
}
