import { Capacitor, registerPlugin } from '@capacitor/core';
import type { EmergencyContact, UserPreferences, EnvironmentalAlert, AppPermissions, SOSHistoryEvent } from '../types';

export interface SecureStoragePlugin {
  setItem(options: { key: string; value: string }): Promise<{ saved: boolean }>;
  getItem(options: { key: string }): Promise<{ value: string | null; found: boolean }>;
  removeItem(options: { key: string }): Promise<{ removed: boolean }>;
}

const SecureStorage = registerPlugin<SecureStoragePlugin>('SecureStorage');

const CONTACTS_KEY = 'pscmr_hearassist_emergency_contacts';
const PREFS_KEY = 'pscmr_hearassist_user_preferences';
const PERMS_KEY = 'pscmr_hearassist_app_permissions';
const ALERTS_HISTORY_KEY = 'pscmr_hearassist_alerts_history';
const SOS_HISTORY_KEY = 'pscmr_hearassist_sos_history';
const REMINDERS_KEY = 'pscmr_hearassist_home_reminders';
const USER_PROFILE_KEY = 'pscmr_hearassist_user_profile';
const ACTIVE_SOS_KEY = 'pscmr_hearassist_active_sos';
const SCHEMA_VERSION_KEY = 'pscmr_hearassist_schema_version';
export const CURRENT_STORAGE_SCHEMA_VERSION = 2;

const SENSITIVE_KEYS = [CONTACTS_KEY, USER_PROFILE_KEY, SOS_HISTORY_KEY] as const;
const NATIVE_PRIMARY_KEYS = [
  CONTACTS_KEY,
  USER_PROFILE_KEY,
  SOS_HISTORY_KEY,
  PREFS_KEY,
  PERMS_KEY,
  ALERTS_HISTORY_KEY,
  REMINDERS_KEY,
] as const;
const secureCache = new Map<string, string>();
const memoryFallback = new Map<string, string>();
const storageErrorListeners = new Set<(message: string) => void>();
let nativeVaultReady = false;

function notifyStorageError(message: string): void {
  console.error(message);
  storageErrorListeners.forEach((cb) => cb(message));
}

function safeWritePrimary(key: string, json: string, label: string): void {
  secureCache.set(key, json);
  memoryFallback.set(key, json);
  if (Capacitor.isNativePlatform() && nativeVaultReady) {
    void SecureStorage.setItem({ key, value: json }).catch((e: any) => {
      notifyStorageError(`Failed to save ${label} to native vault (${e?.message || 'error'}). Kept in cache.`);
      try {
        localStorage.setItem(key, json);
      } catch {
        // already in memoryFallback
      }
    });
    return;
  }
  try {
    localStorage.setItem(key, json);
  } catch (e: any) {
    notifyStorageError(`Failed to save ${label} (${e?.message || 'storage error'}). Kept in memory.`);
  }
}

function safeReadPrimary(key: string): string | null {
  const cached = secureCache.get(key);
  if (cached !== undefined) return cached;
  try {
    return localStorage.getItem(key) ?? memoryFallback.get(key) ?? null;
  } catch {
    return memoryFallback.get(key) ?? null;
  }
}

export interface StoredReminderItem {
  id: string;
  title: string;
  time: string;
  status: 'active' | 'done' | 'pending';
  icon: string;
  remainingSeconds?: number;
  initialSeconds?: number;
}

export interface UserProfile {
  name: string;
  phone: string;
}

const DEFAULT_PROFILE: UserProfile = {
  name: 'User',
  phone: '',
};

const DEFAULT_PREFS: UserPreferences = {
  vibrationEnabled: true,
  highContrast: false,
  textScale: 'normal',
  fallDetectionSensitivity: 'medium',
  autoTTSVolume: 1.0,
  listenContinuously: true,
  hasSeenOnboarding: false,
};

const DEFAULT_PERMS: AppPermissions = {
  microphone: 'prompt',
  sensors: 'prompt',
  location: 'prompt',
  notifications: 'prompt',
};

export const storageService = {
  subscribeStorageError(listener: (message: string) => void): () => void {
    storageErrorListeners.add(listener);
    return () => {
      storageErrorListeners.delete(listener);
    };
  },

  runMigrations(): number {
    try {
      const rawVer = localStorage.getItem(SCHEMA_VERSION_KEY);
      const currentVer = rawVer ? Number.parseInt(rawVer, 10) : 1;
      if (!Number.isFinite(currentVer) || currentVer < CURRENT_STORAGE_SCHEMA_VERSION) {
        // v1 -> v2: Preserve all existing contacts/profile/history while normalizing arrays
        const contacts = this.getContacts();
        if (contacts.length > 0) this.saveContacts(contacts);
        const history = this.getSosHistory();
        if (history.length > 0) this.saveSosHistory(history);
        localStorage.setItem(SCHEMA_VERSION_KEY, String(CURRENT_STORAGE_SCHEMA_VERSION));
      }
      return CURRENT_STORAGE_SCHEMA_VERSION;
    } catch {
      return CURRENT_STORAGE_SCHEMA_VERSION;
    }
  },

  async hydrateAndMigrateSecureStorage(
    overrides?: { secureStorage?: SecureStoragePlugin; isNative?: boolean }
  ): Promise<{ migratedKeys: string[]; errors: string[] }> {
    const useNative = overrides?.isNative ?? Capacitor.isNativePlatform();
    const vault = overrides?.secureStorage ?? SecureStorage;
    const migratedKeys: string[] = [];
    const errors: string[] = [];

    if (!useNative || !vault || typeof vault.getItem !== 'function') {
      return { migratedKeys, errors };
    }

    const sensitiveSet = new Set<string>(SENSITIVE_KEYS);
    for (const key of NATIVE_PRIMARY_KEYS) {
      try {
        const res = await vault.getItem({ key });
        if (res?.found && typeof res.value === 'string') {
          secureCache.set(key, res.value);
          nativeVaultReady = true;
          continue;
        }

        const legacyPlaintext = localStorage.getItem(key);
        if (legacyPlaintext) {
          const writeRes = await vault.setItem({ key, value: legacyPlaintext });
          if (writeRes?.saved) {
            secureCache.set(key, legacyPlaintext);
            if (sensitiveSet.has(key)) {
              localStorage.removeItem(key); // Scrub sensitive plaintext only after verified encrypted write
            }
            migratedKeys.push(key);
            nativeVaultReady = true;
          } else {
            errors.push(`Vault write returned false for ${key}; preserved localStorage fallback.`);
          }
        } else {
          nativeVaultReady = true;
        }
      } catch (err: any) {
        errors.push(`${key}: ${err?.message || 'SecureStorage error'}`);
      }
    }

    return { migratedKeys, errors };
  },

  getUserProfile(): UserProfile {
    try {
      const data = secureCache.get(USER_PROFILE_KEY) ?? localStorage.getItem(USER_PROFILE_KEY);
      if (!data) return DEFAULT_PROFILE;
      const parsed = JSON.parse(data);
      if (!parsed || typeof parsed !== 'object') return DEFAULT_PROFILE;
      return {
        name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name : DEFAULT_PROFILE.name,
        phone: typeof parsed.phone === 'string' ? parsed.phone : '',
      };
    } catch {
      return DEFAULT_PROFILE;
    }
  },

  saveUserProfile(profile: UserProfile): void {
    try {
      const json = JSON.stringify(profile);
      secureCache.set(USER_PROFILE_KEY, json);
      if (Capacitor.isNativePlatform() && nativeVaultReady) {
        void SecureStorage.setItem({ key: USER_PROFILE_KEY, value: json }).catch(() => {
          localStorage.setItem(USER_PROFILE_KEY, json);
        });
      } else {
        localStorage.setItem(USER_PROFILE_KEY, json);
      }
    } catch (e) {
      console.error('Failed to save user profile', e);
    }
  },

  getContacts(): EmergencyContact[] {
    try {
      const data = secureCache.get(CONTACTS_KEY) ?? localStorage.getItem(CONTACTS_KEY);
      if (!data) return [];
      const parsed = JSON.parse(data);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (c): c is EmergencyContact =>
          c &&
          typeof c === 'object' &&
          typeof c.id === 'string' &&
          typeof c.name === 'string' &&
          typeof c.phone === 'string'
      );
    } catch {
      return [];
    }
  },

  saveContacts(contacts: EmergencyContact[]): void {
    try {
      const json = JSON.stringify(contacts);
      secureCache.set(CONTACTS_KEY, json);
      if (Capacitor.isNativePlatform() && nativeVaultReady) {
        void SecureStorage.setItem({ key: CONTACTS_KEY, value: json }).catch(() => {
          localStorage.setItem(CONTACTS_KEY, json);
        });
      } else {
        localStorage.setItem(CONTACTS_KEY, json);
      }
    } catch (e) {
      console.error('Failed to save contacts', e);
    }
  },

  getPreferences(): UserPreferences {
    try {
      const data = safeReadPrimary(PREFS_KEY);
      return data ? { ...DEFAULT_PREFS, ...JSON.parse(data) } : DEFAULT_PREFS;
    } catch {
      return DEFAULT_PREFS;
    }
  },

  savePreferences(prefs: UserPreferences): void {
    safeWritePrimary(PREFS_KEY, JSON.stringify(prefs), 'preferences');
  },

  getPermissions(): AppPermissions {
    try {
      const data = safeReadPrimary(PERMS_KEY);
      return data ? JSON.parse(data) : DEFAULT_PERMS;
    } catch {
      return DEFAULT_PERMS;
    }
  },

  savePermissions(perms: AppPermissions): void {
    safeWritePrimary(PERMS_KEY, JSON.stringify(perms), 'permissions');
  },

  getAlertHistory(): EnvironmentalAlert[] {
    try {
      const data = safeReadPrimary(ALERTS_HISTORY_KEY);
      return data ? JSON.parse(data) : [];
    } catch {
      return [];
    }
  },

  saveAlertHistory(alerts: EnvironmentalAlert[]): void {
    safeWritePrimary(ALERTS_HISTORY_KEY, JSON.stringify(alerts.slice(0, 50)), 'alert history');
  },

  getSosHistory(): SOSHistoryEvent[] {
    try {
      const data = secureCache.get(SOS_HISTORY_KEY) ?? localStorage.getItem(SOS_HISTORY_KEY);
      return data ? JSON.parse(data) : [];
    } catch {
      return [];
    }
  },

  saveSosHistory(events: SOSHistoryEvent[]): void {
    try {
      const json = JSON.stringify(events.slice(0, 50));
      secureCache.set(SOS_HISTORY_KEY, json);
      if (Capacitor.isNativePlatform() && nativeVaultReady) {
        void SecureStorage.setItem({ key: SOS_HISTORY_KEY, value: json }).catch(() => {
          localStorage.setItem(SOS_HISTORY_KEY, json);
        });
      } else {
        localStorage.setItem(SOS_HISTORY_KEY, json);
      }
    } catch (e) {
      console.error('Failed to save SOS history', e);
    }
  },

  getReminders(fallback: StoredReminderItem[]): StoredReminderItem[] {
    try {
      const data = safeReadPrimary(REMINDERS_KEY);
      return data ? JSON.parse(data) : fallback;
    } catch {
      return fallback;
    }
  },

  saveReminders(reminders: StoredReminderItem[]): void {
    safeWritePrimary(REMINDERS_KEY, JSON.stringify(reminders.slice(0, 50)), 'reminders');
  },

  getPendingActiveSos(): {
    eventId: string;
    triggerType: 'manual' | 'automatic';
    phase: 'countdown' | 'sending';
    startedAt: number;
  } | null {
    try {
      const raw = localStorage.getItem(ACTIVE_SOS_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.eventId === 'string') {
        return {
          eventId: parsed.eventId,
          triggerType: parsed.triggerType === 'automatic' ? 'automatic' : 'manual',
          phase: parsed.phase === 'countdown' ? 'countdown' : 'sending',
          startedAt: typeof parsed.startedAt === 'number' ? parsed.startedAt : Date.now(),
        };
      }
      return null;
    } catch {
      return null;
    }
  },

  setPendingActiveSos(
    record: {
      eventId: string;
      triggerType: 'manual' | 'automatic';
      phase: 'countdown' | 'sending';
      startedAt: number;
    } | null
  ): void {
    try {
      if (!record) {
        localStorage.removeItem(ACTIVE_SOS_KEY);
      } else {
        localStorage.setItem(ACTIVE_SOS_KEY, JSON.stringify(record));
      }
    } catch {
      // ignore storage errors
    }
  }
};
