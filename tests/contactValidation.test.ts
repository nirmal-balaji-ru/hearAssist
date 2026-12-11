import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePhoneNumber,
  validateEmergencyContact,
  partitionValidContacts,
} from '../src/services/contactValidation.ts';
import type { EmergencyContact } from '../src/types/index.ts';

test('normalizePhoneNumber preserves leading + and strips formatting', () => {
  assert.equal(normalizePhoneNumber('+91 98765-43210'), '+919876543210');
  assert.equal(normalizePhoneNumber('(555) 123 4567'), '5551234567');
  assert.equal(normalizePhoneNumber('   '), '');
});

test('validateEmergencyContact rejects empty name, invalid numbers, and duplicates', () => {
  const existing: EmergencyContact[] = [
    { id: 'c1', name: 'Mom', phone: '+919876543210', relationship: 'Mother', isPrimary: true },
  ];

  assert.equal(validateEmergencyContact('', '+919876500000', existing).valid, false);
  assert.equal(validateEmergencyContact('Dad', '12345', existing).valid, false);
  assert.equal(validateEmergencyContact('Dad', 'not-a-number', existing).valid, false);
  assert.equal(validateEmergencyContact('Mom 2', '+91 98765-43210', existing).valid, false);

  const ok = validateEmergencyContact('Dad', '+91 91234 56789', existing);
  assert.equal(ok.valid, true);
  assert.equal(ok.normalizedPhone, '+919123456789');
});

test('partitionValidContacts separates valid and invalid without silently dropping', () => {
  const mixed: EmergencyContact[] = [
    { id: '1', name: 'Valid', phone: '+91 98765 43210', relationship: 'Family', isPrimary: true },
    { id: '2', name: 'Dup', phone: '+919876543210', relationship: 'Family', isPrimary: false },
    { id: '3', name: 'Bad', phone: '12', relationship: 'Friend', isPrimary: false },
  ];

  const { valid, invalid } = partitionValidContacts(mixed);
  assert.equal(valid.length, 1);
  assert.equal(invalid.length, 2);
});
