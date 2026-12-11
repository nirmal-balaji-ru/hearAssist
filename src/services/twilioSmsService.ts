// Emergency SMS Dispatch Service: Native Android SIM (PendingIntent verified), Backend SMS Gateway, & User-Mediated SMS Composer

import { Capacitor, registerPlugin } from '@capacitor/core';
import type { EmergencyContact, LocationData, SmsDeliveryState } from '../types';
import { partitionValidContacts } from './contactValidation.ts';
import { isAiProxyConfigured, postToAiProxy } from './aiProxyClient.ts';

export interface SmsDispatchPayload {
  eventId: string;
  triggerType: 'manual' | 'automatic';
  senderName: string;
  emergencyMessage: string;
  location: LocationData;
  contacts: EmergencyContact[];
  timestamp: number;
}

export interface RecipientSmsResult {
  contactId: string;
  name: string;
  phone: string;
  deliveryState: SmsDeliveryState;
  messageId: string;
  error?: string;
}

export interface SmsDispatchResult {
  eventId: string;
  success: boolean;
  deliveryState: SmsDeliveryState;
  contactsNotifiedCount: number;
  skippedInvalidCount: number;
  recipientResults: RecipientSmsResult[];
  messageId: string;
  statusMessage: string;
  dispatchMethod: 'direct_android_sim' | 'twilio' | 'native_composer' | 'none';
}

export interface DirectSmsPlugin {
  openSmsComposer?(options: { phones: string; message: string }): Promise<{
    opened: boolean;
    method?: string;
  }>;
  sendDirectSms(options: { phone: string; message: string }): Promise<{
    success: boolean;
    deliveryState?: SmsDeliveryState;
    messageId?: string;
    parts?: number;
  }>;
  addListener?: (
    eventName: 'smsDeliveryStatus',
    listenerFunc: (event: { messageId: string; phone: string; deliveryState: SmsDeliveryState }) => void
  ) => Promise<{ remove: () => Promise<void> }>;
}

const DirectSms = registerPlugin<DirectSmsPlugin>('DirectSms');

class TwilioSmsService {
  private inFlightEvents = new Set<string>();
  private completedEvents = new Map<string, SmsDispatchResult>();

  public constructEmergencySmsBody(triggerType: 'manual' | 'automatic', location?: LocationData): string {
    const timeString = new Date().toLocaleString('en-IN', {
      day: 'numeric',
      month: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    });

    const hasCoords =
      location?.isAvailable &&
      typeof location.latitude === 'number' &&
      typeof location.longitude === 'number' &&
      Number.isFinite(location.latitude) &&
      Number.isFinite(location.longitude);

    const accuracyPart =
      hasCoords && typeof location?.accuracy === 'number' && Number.isFinite(location.accuracy)
        ? `\n- Accuracy: ~${Math.round(location.accuracy)}m${location.stale ? ' (last known)' : ''}`
        : '';

    const locSection = hasCoords
      ? `📍 GPS Coordinates:\n- Latitude: ${location.latitude}\n- Longitude: ${location.longitude}${
          location.altitude !== null ? `\n- Altitude: ${Math.round(location.altitude)}m` : ''
        }${accuracyPart}\n- Google Maps: ${location.mapsUrl}`
      : '📍 GPS Coordinates: Unavailable (Location permission not granted or GPS off)';

    if (triggerType === 'automatic') {
      return `🆘 [HELP NEEDED] - Safety Net Alert!\nA Safety Net User is in an emergency (Impact/Fall or Keyword Detected).\n\n${locSection}\n\n🕒 Time: ${timeString}`;
    }

    return `🆘 [HELP NEEDED] - Safety Net Alert!\nA Safety Net User is in an emergency.\n\n${locSection}\n\n🕒 Time: ${timeString}`;
  }

  public async dispatchEmergencySms(
    payload: SmsDispatchPayload,
    overrides?: { directSms?: DirectSmsPlugin; isNative?: boolean }
  ): Promise<SmsDispatchResult> {
    const { contacts, triggerType, location, eventId } = payload;

    const existing = this.completedEvents.get(eventId);
    if (existing && (existing.deliveryState === 'ACCEPTED' || existing.deliveryState === 'DELIVERED')) {
      return existing;
    }

    if (this.inFlightEvents.has(eventId)) {
      return {
        eventId,
        success: false,
        deliveryState: 'SENDING',
        contactsNotifiedCount: 0,
        skippedInvalidCount: 0,
        recipientResults: [],
        messageId: '',
        statusMessage: 'Emergency dispatch is already in progress for this event.',
        dispatchMethod: 'none',
      };
    }

    if (contacts.length === 0) {
      return {
        eventId,
        success: false,
        deliveryState: 'FAILED',
        contactsNotifiedCount: 0,
        skippedInvalidCount: 0,
        recipientResults: [],
        messageId: '',
        statusMessage: 'No emergency contacts set. Please add contacts in Safety Settings.',
        dispatchMethod: 'none',
      };
    }

    const { valid: validContacts, invalid: invalidContacts } = partitionValidContacts(contacts);
    const invalidResults: RecipientSmsResult[] = invalidContacts.map((c) => ({
      contactId: c.id,
      name: c.name,
      phone: c.phone,
      deliveryState: 'FAILED',
      messageId: '',
      error: 'Invalid or duplicate phone number',
    }));

    if (validContacts.length === 0) {
      return {
        eventId,
        success: false,
        deliveryState: 'FAILED',
        contactsNotifiedCount: 0,
        skippedInvalidCount: invalidContacts.length,
        recipientResults: invalidResults,
        messageId: '',
        statusMessage: `All ${invalidContacts.length} saved contact number(s) are invalid. Please update them with valid 7-15 digit phone numbers.`,
        dispatchMethod: 'none',
      };
    }

    this.inFlightEvents.add(eventId);

    try {
      const smsBody = this.constructEmergencySmsBody(triggerType, location);
      const invalidNote =
        invalidContacts.length > 0 ? ` (${invalidContacts.length} invalid number skipped)` : '';

      const useNative = overrides?.isNative ?? Capacitor.isNativePlatform();
      const smsPlugin = overrides?.directSms ?? DirectSms;

      // For manual SOS on modern Android, prefer user-mediated ACTION_SENDTO / Share Sheet as primary
      // (SEND_SMS is heavily restricted on Android 13+/Play Store), keeping Direct SIM as secondary or automatic path.
      if (
        triggerType === 'manual' &&
        useNative &&
        smsPlugin &&
        typeof smsPlugin.openSmsComposer === 'function'
      ) {
        try {
          const phonesStr = validContacts.map((c) => c.phone).join(',');
          const composerRes = await smsPlugin.openSmsComposer({
            phones: phonesStr,
            message: smsBody,
          });
          if (composerRes?.opened) {
            return {
              eventId,
              success: false,
              deliveryState: 'COMPOSER_OPENED',
              contactsNotifiedCount: 0,
              skippedInvalidCount: invalidContacts.length,
              recipientResults: [
                ...invalidResults,
                ...validContacts.map((c) => ({
                  contactId: c.id,
                  name: c.name,
                  phone: c.phone,
                  deliveryState: 'COMPOSER_OPENED' as SmsDeliveryState,
                  messageId: '',
                })),
              ],
              messageId: `composer-${Date.now()}`,
              statusMessage: `Opened ${composerRes.method || 'SMS Composer'} for ${validContacts.length} contact${validContacts.length > 1 ? 's' : ''}. Tap Send to complete dispatch.${invalidNote}`,
              dispatchMethod: 'native_composer',
            };
          }
        } catch (err: any) {
          console.error('openSmsComposer failed, falling back to Direct SIM / gateway:', err);
        }
      }

      // PATH A / SECONDARY: DIRECT NATIVE ANDROID SIM CARD DISPATCH (Verified via SmsManager PendingIntent)
      if (useNative && smsPlugin && typeof smsPlugin.sendDirectSms === 'function') {
        let acceptedCount = 0;
        let lastNativeError = '';
        let lastMessageId = '';
        const recipientResults: RecipientSmsResult[] = [...invalidResults];

        for (const contact of validContacts) {
          try {
            const res = await smsPlugin.sendDirectSms({
              phone: contact.phone,
              message: smsBody,
            });
            if (res && res.success) {
              acceptedCount++;
              const msgId = res.messageId || `sim-${Date.now()}`;
              lastMessageId = msgId;
              recipientResults.push({
                contactId: contact.id,
                name: contact.name,
                phone: contact.phone,
                deliveryState: res.deliveryState || 'ACCEPTED',
                messageId: msgId,
              });
            } else {
              recipientResults.push({
                contactId: contact.id,
                name: contact.name,
                phone: contact.phone,
                deliveryState: 'FAILED',
                messageId: '',
                error: 'SIM dispatch returned unsuccessful state',
              });
            }
          } catch (err: any) {
            const errMsg = err?.message || 'SIM dispatch rejected';
            lastNativeError = errMsg;
            recipientResults.push({
              contactId: contact.id,
              name: contact.name,
              phone: contact.phone,
              deliveryState: 'FAILED',
              messageId: '',
              error: errMsg,
            });
            console.warn(`Direct SIM SMS failed for contact ${contact.id}:`, errMsg);
          }
        }

        if (acceptedCount > 0) {
          const result: SmsDispatchResult = {
            eventId,
            success: true,
            deliveryState: 'ACCEPTED',
            contactsNotifiedCount: acceptedCount,
            skippedInvalidCount: invalidContacts.length,
            recipientResults,
            messageId: lastMessageId || `direct-sim-${Date.now()}`,
            statusMessage: `Carrier accepted SOS SMS from your SIM for ${acceptedCount}/${validContacts.length} contact${acceptedCount > 1 ? 's' : ''}.${invalidNote} Handset delivery depends on recipient signal.`,
            dispatchMethod: 'direct_android_sim',
          };
          this.rememberResult(eventId, result);
          return result;
        }

        if (lastNativeError) {
          return {
            eventId,
            success: false,
            deliveryState: 'FAILED',
            contactsNotifiedCount: 0,
            skippedInvalidCount: invalidContacts.length,
            recipientResults,
            messageId: '',
            statusMessage: `Direct SIM SMS failed: ${lastNativeError}${invalidNote}`,
            dispatchMethod: 'direct_android_sim',
          };
        }
      }

      // PATH B: Backend SMS Gateway Backup (keeps Twilio credentials server-side)
      if (isAiProxyConfigured()) {
        let acceptedCount = 0;
        const recipientResults: RecipientSmsResult[] = [...invalidResults];

        for (const contact of validContacts) {
          const proxyRes = await postToAiProxy<{ deliveryState?: SmsDeliveryState; sid?: string }>(
            '/api/sms',
            { to: contact.phone, message: smsBody },
            10000
          );
          if (proxyRes.ok && proxyRes.data?.deliveryState === 'ACCEPTED') {
            acceptedCount++;
            recipientResults.push({
              contactId: contact.id,
              name: contact.name,
              phone: contact.phone,
              deliveryState: 'ACCEPTED',
              messageId: proxyRes.data.sid || `gateway-${Date.now()}`,
            });
          } else {
            recipientResults.push({
              contactId: contact.id,
              name: contact.name,
              phone: contact.phone,
              deliveryState: 'FAILED',
              messageId: '',
              error: proxyRes.error || 'Gateway rejected SMS',
            });
          }
        }

        if (acceptedCount > 0) {
          const result: SmsDispatchResult = {
            eventId,
            success: true,
            deliveryState: 'ACCEPTED',
            contactsNotifiedCount: acceptedCount,
            skippedInvalidCount: invalidContacts.length,
            recipientResults,
            messageId: `gateway-${Date.now()}`,
            statusMessage: `Backend SMS gateway accepted alert for ${acceptedCount}/${validContacts.length} contact${acceptedCount > 1 ? 's' : ''}.${invalidNote}`,
            dispatchMethod: 'twilio',
          };
          this.rememberResult(eventId, result);
          return result;
        }
      }

      // PATH C: User-Mediated Native SMS Composer (NOT confirmed delivery!)
      if (typeof window !== 'undefined' && /Android|iPhone|iPad/i.test(navigator.userAgent)) {
        try {
          const recipients = validContacts.map((c) => c.phone).join(',');
          const smsUri = `sms:${recipients}?body=${encodeURIComponent(smsBody)}`;
          window.location.href = smsUri;

          return {
            eventId,
            success: false,
            deliveryState: 'COMPOSER_OPENED',
            contactsNotifiedCount: 0,
            skippedInvalidCount: invalidContacts.length,
            recipientResults: [
              ...invalidResults,
              ...validContacts.map((c) => ({
                contactId: c.id,
                name: c.name,
                phone: c.phone,
                deliveryState: 'COMPOSER_OPENED' as SmsDeliveryState,
                messageId: '',
              })),
            ],
            messageId: `composer-${Date.now()}`,
            statusMessage: `Opened your SMS app for ${validContacts.length} contact${validContacts.length > 1 ? 's' : ''}. Tap Send inside your messaging app to complete dispatch.${invalidNote}`,
            dispatchMethod: 'native_composer',
          };
        } catch (err) {
          console.warn('Native SMS composer launch failed:', err);
        }
      }

      // PATH D: Truthful Failure (Never fabricate success!)
      return {
        eventId,
        success: false,
        deliveryState: 'FAILED',
        contactsNotifiedCount: 0,
        skippedInvalidCount: invalidContacts.length,
        recipientResults: [
          ...invalidResults,
          ...validContacts.map((c) => ({
            contactId: c.id,
            name: c.name,
            phone: c.phone,
            deliveryState: 'FAILED' as SmsDeliveryState,
            messageId: '',
            error: 'No SMS transport available',
          })),
        ],
        messageId: '',
        statusMessage:
          'Emergency SMS could not be sent. Verify SIM service, SMS permission, or configure a backend SMS gateway.',
        dispatchMethod: 'none',
      };
    } finally {
      this.inFlightEvents.delete(eventId);
    }
  }

  public onDeliveryStatus(
    cb: (event: { messageId: string; phone: string; deliveryState: SmsDeliveryState }) => void
  ): () => void {
    if (!Capacitor.isNativePlatform() || !DirectSms || typeof DirectSms.addListener !== 'function') {
      return () => {};
    }
    let handle: { remove: () => Promise<void> } | null = null;
    void DirectSms.addListener('smsDeliveryStatus', cb).then((h) => {
      handle = h;
    });
    return () => {
      if (handle) void handle.remove();
    };
  }

  private rememberResult(eventId: string, result: SmsDispatchResult): void {
    this.completedEvents.set(eventId, result);
    if (this.completedEvents.size > 25) {
      const oldestKey = this.completedEvents.keys().next().value;
      if (oldestKey) this.completedEvents.delete(oldestKey);
    }
  }
}

export const twilioSmsService = new TwilioSmsService();
