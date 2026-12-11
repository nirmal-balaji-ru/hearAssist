import test from 'node:test';
import assert from 'node:assert/strict';
import { twilioSmsService } from '../src/services/twilioSmsService.ts';
import { storageService } from '../src/services/storageService.ts';
import { UNAVAILABLE_LOCATION, buildValidatedLocation } from '../src/services/locationService.ts';

test('dispatchEmergencySms never returns fake success when no live transport exists', async () => {
  const result = await twilioSmsService.dispatchEmergencySms({
    eventId: 'evt-no-transport-1',
    triggerType: 'manual',
    senderName: 'Test User',
    emergencyMessage: 'Help',
    location: UNAVAILABLE_LOCATION,
    contacts: [
      { id: 'c1', name: 'Mom', phone: '+919876543210', relationship: 'Mother', isPrimary: true },
    ],
    timestamp: Date.now(),
  });

  assert.equal(result.success, false);
  assert.equal(result.deliveryState, 'FAILED');
  assert.equal(result.contactsNotifiedCount, 0);
  assert.equal(result.recipientResults[0].deliveryState, 'FAILED');
});

test('dispatchEmergencySms rejects empty contacts and all-invalid contacts cleanly', async () => {
  const emptyRes = await twilioSmsService.dispatchEmergencySms({
    eventId: 'evt-empty',
    triggerType: 'manual',
    senderName: 'Test User',
    emergencyMessage: 'Help',
    location: UNAVAILABLE_LOCATION,
    contacts: [],
    timestamp: Date.now(),
  });
  assert.equal(emptyRes.success, false);
  assert.equal(emptyRes.deliveryState, 'FAILED');

  const invalidRes = await twilioSmsService.dispatchEmergencySms({
    eventId: 'evt-invalid',
    triggerType: 'manual',
    senderName: 'Test User',
    emergencyMessage: 'Help',
    location: UNAVAILABLE_LOCATION,
    contacts: [{ id: 'c1', name: 'Bad', phone: '123', relationship: 'Friend', isPrimary: true }],
    timestamp: Date.now(),
  });
  assert.equal(invalidRes.success, false);
  assert.equal(invalidRes.deliveryState, 'FAILED');
  assert.equal(invalidRes.skippedInvalidCount, 1);
  assert.equal(invalidRes.recipientResults[0].deliveryState, 'FAILED');
});

test('dispatchEmergencySms handles permission denied, partial multi-recipient failure, and idempotency', async () => {
  // 1. Permission denied on native SIM
  const permDenied = await twilioSmsService.dispatchEmergencySms(
    {
      eventId: 'evt-perm-denied',
      triggerType: 'manual',
      senderName: 'Test',
      emergencyMessage: 'Help',
      location: UNAVAILABLE_LOCATION,
      contacts: [{ id: 'c1', name: 'Mom', phone: '+919876543210', relationship: 'Mother', isPrimary: true }],
      timestamp: Date.now(),
    },
    {
      isNative: true,
      directSms: {
        sendDirectSms: async () => {
          throw new Error('SEND_SMS permission denied by user');
        },
      },
    }
  );
  assert.equal(permDenied.success, false);
  assert.equal(permDenied.deliveryState, 'FAILED');
  assert.match(permDenied.statusMessage, /permission denied/i);

  // 2. Multiple recipients: 1 accepted, 1 carrier rejected -> per-recipient tracking + idempotency
  let callCount = 0;
  const multiPayload = {
    eventId: 'evt-multi-idempotent',
    triggerType: 'manual' as const,
    senderName: 'Test',
    emergencyMessage: 'Help',
    location: UNAVAILABLE_LOCATION,
    contacts: [
      { id: 'c1', name: 'Mom', phone: '+919876543210', relationship: 'Mother', isPrimary: true },
      { id: 'c2', name: 'Dad', phone: '+919123456789', relationship: 'Father', isPrimary: false },
    ],
    timestamp: Date.now(),
  };

  const mockBridge = {
    sendDirectSms: async ({ phone }: { phone: string }) => {
      callCount++;
      if (phone === '+919123456789') {
        throw new Error('No cellular service available');
      }
      return { success: true, deliveryState: 'ACCEPTED' as const, messageId: 'sim-1' };
    },
  };

  const first = await twilioSmsService.dispatchEmergencySms(multiPayload, {
    isNative: true,
    directSms: mockBridge,
  });
  assert.equal(first.success, true);
  assert.equal(first.deliveryState, 'ACCEPTED'); // Distinct from DELIVERED!
  assert.equal(first.contactsNotifiedCount, 1);
  assert.equal(first.recipientResults.length, 2);
  assert.equal(first.recipientResults[0].deliveryState, 'ACCEPTED');
  assert.equal(first.recipientResults[1].deliveryState, 'FAILED');

  // Re-dispatching same eventId must return cached result without calling bridge again
  const duplicate = await twilioSmsService.dispatchEmergencySms(multiPayload, {
    isNative: true,
    directSms: mockBridge,
  });
  assert.equal(callCount, 2);
  assert.equal(duplicate.eventId, first.eventId);
});

test('storageService tracks and clears interrupted active SOS across process termination', () => {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  };

  storageService.setPendingActiveSos({
    eventId: 'evt-crash-1',
    triggerType: 'automatic',
    phase: 'sending',
    startedAt: 123456,
  });
  const pending = storageService.getPendingActiveSos();
  assert.equal(pending?.eventId, 'evt-crash-1');
  assert.equal(pending?.phase, 'sending');

  storageService.setPendingActiveSos(null);
  assert.equal(storageService.getPendingActiveSos(), null);
});

test('constructEmergencySmsBody reflects real GPS coordinates or explicit unavailable state', () => {
  const withLoc = twilioSmsService.constructEmergencySmsBody(
    'manual',
    buildValidatedLocation(16.5062, 80.648, 20, 15, Date.now())
  );
  assert.match(withLoc, /Latitude: 16\.5062/);
  assert.match(withLoc, /Accuracy: ~15m/);

  const noLoc = twilioSmsService.constructEmergencySmsBody('automatic', UNAVAILABLE_LOCATION);
  assert.match(noLoc, /Unavailable/);
});
