import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { Capacitor } from '@capacitor/core';
import { BackgroundSos } from '../services/backgroundSosService';
import type {
  ActiveTab,
  EnvironmentalAlert,
  EmergencyContact,
  UserPreferences,
  AppPermissions,
  SoundCategory,
  SOSState,
  LocationData,
  SOSHistoryEvent,
  SmsDeliveryState,
} from '../types';
import { storageService, type UserProfile, type StoredReminderItem } from '../services/storageService';
import { sensorService } from '../services/sensorService';
import { soundClassifier } from '../services/soundClassifier';
import { speechService } from '../services/speechService';
import { locationService } from '../services/locationService';
import { hapticService } from '../services/hapticService';
import { twilioSmsService } from '../services/twilioSmsService';

const DEFAULT_REMINDERS: StoredReminderItem[] = [
  { id: 'rem-1', title: 'Laundry', time: 'Completed • 10 mins ago', status: 'done', icon: '🧺' },
  { id: 'rem-2', title: 'Cooking (Oven)', time: '01:00 remaining', status: 'active', icon: '🍳', remainingSeconds: 60, initialSeconds: 60 },
  { id: 'rem-3', title: 'Water Plants', time: 'Tomorrow, 9:00 AM', status: 'pending', icon: '🪴' },
];

interface AppContextType {
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
  
  // User Profile
  userProfile: UserProfile;
  updateUserProfile: (profile: UserProfile) => void;

  // Emergency SOS State Machine
  sosState: SOSState;
  sosCountdownSeconds: number;
  sosTriggerType: 'manual' | 'automatic';
  isSystemArmed: boolean;
  setIsSystemArmed: (armed: boolean) => void;
  locationData: LocationData | null;
  lastRelayoStatus: string;
  lastDeliveryState: SmsDeliveryState | null;

  triggerSosCountdown: (source?: 'manual' | 'automatic') => void;
  cancelSosCountdown: () => void;
  retrySosDispatch: () => void;
  resetSosState: () => void;

  // Alerts & Event History
  alertsHistory: EnvironmentalAlert[];
  sosHistory: SOSHistoryEvent[];
  activeAlert: EnvironmentalAlert | null;
  dismissActiveAlert: () => void;
  clearAlertsHistory: () => void;
  triggerSimulatedAlert: (category?: SoundCategory) => void;

  // Sound Monitoring
  isSoundMonitoringActive: boolean;
  toggleSoundMonitoring: (enable?: boolean) => Promise<boolean>;

  // Global Home Reminders & Timers
  reminders: StoredReminderItem[];
  toggleReminderStatus: (id: string) => void;
  addReminderTimer: (title: string, seconds: number, icon?: string) => void;

  // Contacts & Preferences
  contacts: EmergencyContact[];
  updateContacts: (contacts: EmergencyContact[]) => void;
  preferences: UserPreferences;
  updatePreferences: (prefs: UserPreferences) => void;
  permissions: AppPermissions;
  updatePermissions: (perms: Partial<AppPermissions>) => void;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [activeTab, setActiveTab] = useState<ActiveTab>('dashboard');
  
  // User Profile & Contacts & Preferences
  const [userProfile, setUserProfile] = useState<UserProfile>(() => storageService.getUserProfile());
  const [contacts, setContacts] = useState<EmergencyContact[]>(() => storageService.getContacts());
  const [preferences, setPreferences] = useState<UserPreferences>(() => storageService.getPreferences());
  const [permissions, setPermissions] = useState<AppPermissions>(() => storageService.getPermissions());

  const updateUserProfile = (profile: UserProfile) => {
    setUserProfile(profile);
    storageService.saveUserProfile(profile);
  };

  // Alerts & History state
  const [alertsHistory, setAlertsHistory] = useState<EnvironmentalAlert[]>(() => storageService.getAlertHistory());
  const [sosHistory, setSosHistory] = useState<SOSHistoryEvent[]>(() => {
    const existing = storageService.getSosHistory();
    const interrupted = storageService.getPendingActiveSos();
    if (!interrupted) return existing;

    storageService.setPendingActiveSos(null);
    const wasBeforeDispatch = interrupted.phase === 'countdown';
    const recoveryEvent: SOSHistoryEvent = {
      id: `sos-interrupted-${Date.now()}`,
      eventId: interrupted.eventId,
      timestamp: interrupted.startedAt || Date.now(),
      type: interrupted.triggerType,
      status: wasBeforeDispatch ? 'cancelled' : 'failed',
      deliveryState: wasBeforeDispatch ? 'CANCELLED' : 'UNKNOWN',
      contactsNotifiedCount: 0,
      locationString: 'Location unavailable',
      notes: wasBeforeDispatch
        ? 'App closed during SOS countdown before dispatch (no SMS sent).'
        : 'App closed during SOS dispatch — delivery status unknown (not auto-resent).',
    };
    const next = [recoveryEvent, ...existing];
    storageService.saveSosHistory(next);
    return next;
  });
  const [activeAlert, setActiveAlert] = useState<EnvironmentalAlert | null>(null);
  const [isSoundMonitoringActive, setIsSoundMonitoringActive] = useState(true);
  const [reminders, setReminders] = useState<StoredReminderItem[]>(() =>
    storageService.getReminders(DEFAULT_REMINDERS)
  );

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    void storageService.hydrateAndMigrateSecureStorage().then(() => {
      setUserProfile(storageService.getUserProfile());
      setContacts(storageService.getContacts());
      setSosHistory(storageService.getSosHistory());
    });
  }, []);

  useEffect(() => {
    storageService.saveReminders(reminders);
  }, [reminders]);

  // Global 1-Second Reminder Countdown Ticker (keeps running across all tabs)
  useEffect(() => {
    const timerInterval = setInterval(() => {
      setReminders((prev) => {
        let changed = false;
        const next = prev.map((item) => {
          if (item.status === 'active' && typeof item.remainingSeconds === 'number') {
            if (item.remainingSeconds > 1) {
              changed = true;
              const nextSec = item.remainingSeconds - 1;
              const mins = Math.floor(nextSec / 60);
              const secs = nextSec % 60;
              return {
                ...item,
                remainingSeconds: nextSec,
                time: `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')} remaining`,
              };
            } else if (item.remainingSeconds === 1) {
              changed = true;
              hapticService.vibrate([800, 150, 800, 150, 1000]);
              speechService.speak(`Attention! It is time to ${item.title}!`, 1.0);
              return {
                ...item,
                remainingSeconds: 0,
                status: 'done' as const,
                time: `⏰ ALARM FINISHED! Time to ${item.title}`,
              };
            }
          }
          return item;
        });
        return changed ? next : prev;
      });
    }, 1000);

    return () => clearInterval(timerInterval);
  }, []);

  // SOS State Machine
  const [sosState, setSosState] = useState<SOSState>('normal');
  const [sosCountdownSeconds, setSosCountdownSeconds] = useState(5);
  const [sosTriggerType, setSosTriggerType] = useState<'manual' | 'automatic'>('manual');
  const [isSystemArmed, setIsSystemArmedState] = useState(true);
  const setIsSystemArmed = useCallback((armed: boolean) => {
    setIsSystemArmedState(armed);
    if (armed && Capacitor.isNativePlatform()) {
      void BackgroundSos.isIgnoringBatteryOptimizations?.().then((res) => {
        if (res && !res.ignoring) {
          void BackgroundSos.requestBatteryOptimizationExemption?.();
        }
      });
    }
  }, []);
  const isSystemArmedRef = useRef(isSystemArmed);
  useEffect(() => {
    isSystemArmedRef.current = isSystemArmed;
  }, [isSystemArmed]);
  const [locationData, setLocationData] = useState<LocationData | null>(null);
  const [lastRelayoStatus, setLastRelayoStatus] = useState<string>('');
  const [lastDeliveryState, setLastDeliveryState] = useState<SmsDeliveryState | null>(null);

  const sosStateRef = useRef<SOSState>(sosState);
  useEffect(() => {
    sosStateRef.current = sosState;
  }, [sosState]);

  const activeEventIdRef = useRef<string>('');
  const possibleEmergencyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isDispatchingRef = useRef(false);

  const contactsRef = useRef(contacts);
  useEffect(() => {
    contactsRef.current = contacts;
  }, [contacts]);

  // Fetch Live GPS Location on Startup
  useEffect(() => {
    locationService.getCurrentLocation().then((loc) => {
      setLocationData(loc);
    });
  }, []);

  // Sync preferences with sensor sensitivity
  useEffect(() => {
    sensorService.setSensitivity(preferences.fallDetectionSensitivity);
  }, [preferences.fallDetectionSensitivity]);

  // Sync Emergency Contacts, Armed state, and Sensitivity to Native Android Background Foreground Service
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    BackgroundSos.syncConfig({
      contactsJson: JSON.stringify(contacts),
      armed: isSystemArmed,
      sensitivity: preferences.fallDetectionSensitivity,
    }).catch((err) => {
      console.warn('BackgroundSos sync failed:', err);
    });
  }, [contacts, isSystemArmed, preferences.fallDetectionSensitivity]);

  const triggerSosCountdown = useCallback((source: 'manual' | 'automatic' = 'manual') => {
    if (
      sosStateRef.current === 'possible_emergency' ||
      sosStateRef.current === 'countdown' ||
      sosStateRef.current === 'sending'
    ) {
      return;
    }

    if (contactsRef.current.length === 0) {
      setSosState('no_contacts');
      return;
    }

    if (cancelResetTimerRef.current) {
      clearTimeout(cancelResetTimerRef.current);
      cancelResetTimerRef.current = null;
    }

    activeEventIdRef.current = `sos-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    storageService.setPendingActiveSos({
      eventId: activeEventIdRef.current,
      triggerType: source,
      phase: 'countdown',
      startedAt: Date.now(),
    });
    setLastDeliveryState('QUEUED');
    setSosTriggerType(source);
    setSosCountdownSeconds(5);
    setSosState(source === 'automatic' ? 'possible_emergency' : 'countdown');

    locationService.getCurrentLocation().then((loc) => {
      setLocationData(loc);
    });

    if (source === 'automatic') {
      if (possibleEmergencyTimerRef.current) {
        clearTimeout(possibleEmergencyTimerRef.current);
      }
      possibleEmergencyTimerRef.current = setTimeout(() => {
        possibleEmergencyTimerRef.current = null;
        if (sosStateRef.current === 'possible_emergency') {
          setSosState('countdown');
        }
      }, 800);
    }
  }, []);

  const recordEnvironmentalAlert = useCallback((newAlert: EnvironmentalAlert) => {
    setActiveAlert(newAlert);
    setAlertsHistory((prev) => {
      const next = [newAlert, ...prev];
      storageService.saveAlertHistory(next);
      return next;
    });
  }, []);

  const handleKeywordSos = useCallback((_keyword: string) => {
    if (isSystemArmedRef.current) {
      triggerSosCountdown('automatic');
    }
  }, [triggerSosCountdown]);

  // AUTOMATED EMERGENCY SMS DISPATCH VIA VERIFIED NATIVE SIM / TWILIO / COMPOSER
  const dispatchEmergencyAlert = useCallback(async () => {
    if (isDispatchingRef.current) return;
    isDispatchingRef.current = true;

    try {
      setSosState('sending');
      setLastDeliveryState('SENDING');

      const loc =
        locationData && locationData.isAvailable && !locationData.stale
          ? locationData
          : await locationService.getCurrentLocation();
      setLocationData(loc);

      const eventId =
        activeEventIdRef.current || `sos-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      storageService.setPendingActiveSos({
        eventId,
        triggerType: sosTriggerType,
        phase: 'sending',
        startedAt: Date.now(),
      });

      const smsPayload = {
        eventId,
        triggerType: sosTriggerType,
        senderName: userProfile.name || 'HearAssist User',
        emergencyMessage: twilioSmsService.constructEmergencySmsBody(sosTriggerType, loc),
        location: loc,
        contacts: contactsRef.current,
        timestamp: Date.now(),
      };

      const result = await twilioSmsService.dispatchEmergencySms(smsPayload);
      setLastDeliveryState(result.deliveryState);
      setLastRelayoStatus(result.statusMessage);

      if (result.success) {
        setSosState('sent');
        if (preferences.vibrationEnabled) {
          hapticService.notifyDispatched();
        }

        const sentEvent: SOSHistoryEvent = {
          id: `sos-sent-${Date.now()}`,
          eventId: result.eventId,
          timestamp: Date.now(),
          type: sosTriggerType,
          status: 'sent',
          deliveryState: result.deliveryState,
          dispatchMethod: result.dispatchMethod,
          contactsNotifiedCount: result.contactsNotifiedCount,
          locationString: loc.mapsUrl || 'Location unavailable',
          notes: result.statusMessage,
        };
        setSosHistory((prev) => {
          const next = [sentEvent, ...prev];
          storageService.saveSosHistory(next);
          return next;
        });
      } else {
        setSosState('failed');
        const failedEvent: SOSHistoryEvent = {
          id: `sos-fail-${Date.now()}`,
          eventId: result.eventId,
          timestamp: Date.now(),
          type: sosTriggerType,
          status: 'failed',
          deliveryState: result.deliveryState,
          dispatchMethod: result.dispatchMethod,
          contactsNotifiedCount: 0,
          locationString: loc.mapsUrl || 'Location unavailable',
          notes: result.statusMessage,
        };
        setSosHistory((prev) => {
          const next = [failedEvent, ...prev];
          storageService.saveSosHistory(next);
          return next;
        });
      }
    } finally {
      storageService.setPendingActiveSos(null);
      isDispatchingRef.current = false;
    }
  }, [locationData, sosTriggerType, preferences.vibrationEnabled, userProfile.name]);

  // Listen for authoritative handset SMS delivery receipts from DirectSmsPlugin
  useEffect(() => {
    return twilioSmsService.onDeliveryStatus((ev) => {
      if (ev.deliveryState === 'DELIVERED') {
        setLastDeliveryState('DELIVERED');
        setLastRelayoStatus((prev) =>
          prev ? `${prev} (Handset delivery confirmed)` : 'Handset SMS delivery confirmed.'
        );
        setSosHistory((prev) => {
          if (prev.length === 0) return prev;
          const updated = prev.map((item, idx) =>
            idx === 0 && item.status === 'sent'
              ? { ...item, deliveryState: 'DELIVERED' as SmsDeliveryState, notes: `${item.notes || ''} [DELIVERED]`.trim() }
              : item
          );
          storageService.saveSosHistory(updated);
          return updated;
        });
      }
    });
  }, []);

  // Handle sensor impact trigger (respects Armed/Disarmed state)
  useEffect(() => {
    const handleImpact = (_magnitude: number, _confidence: number) => {
      if (isSystemArmedRef.current) {
        triggerSosCountdown('automatic');
      }
    };

    sensorService.startListening(handleImpact);
    return () => {
      sensorService.stopListening(handleImpact);
    };
  }, [triggerSosCountdown]);

  // MICROPHONE OWNERSHIP & TAB ISOLATION MANAGER
  useEffect(() => {
    // 1. COMMUNICATE TAB: Speech-to-Text has 100% exclusive priority. Stop soundClassifier.
    if (activeTab === 'communication') {
      if (soundClassifier.isMonitoring()) {
        soundClassifier.stop();
      }
      return;
    }

    // 2. AWARENESS TAB, CONTINUOUS LISTENING, OR ARMED SAFETY NET: Run environmental sound & keyword SOS detection
    if (activeTab === 'awareness' || preferences.listenContinuously || isSystemArmed) {
      const tryStartAwarenessMic = () => {
        if (isSoundMonitoringActive && !soundClassifier.isMonitoring()) {
          soundClassifier.start(recordEnvironmentalAlert, handleKeywordSos);
        }
      };

      tryStartAwarenessMic();

      const handleUserTouch = () => {
        tryStartAwarenessMic();
      };

      window.addEventListener('click', handleUserTouch);
      window.addEventListener('touchstart', handleUserTouch);

      return () => {
        window.removeEventListener('click', handleUserTouch);
        window.removeEventListener('touchstart', handleUserTouch);
        if (soundClassifier.isMonitoring()) {
          soundClassifier.stop();
        }
      };
    }

    // 3. OTHER TABS (Learn, Settings, Dashboard) when listenContinuously is OFF: Ensure soundClassifier is stopped so mic is idle.
    if (soundClassifier.isMonitoring()) {
      soundClassifier.stop();
    }
  }, [activeTab, isSoundMonitoringActive, preferences.listenContinuously, isSystemArmed, recordEnvironmentalAlert, handleKeywordSos]);

  // SOS 5-Second Countdown Effect
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;

    if (sosState === 'countdown' && sosCountdownSeconds > 0) {
      if (preferences.vibrationEnabled) {
        hapticService.startEmergencyCountdownHaptics(sosCountdownSeconds);
      }

      timer = setTimeout(() => {
        setSosCountdownSeconds((prev) => prev - 1);
      }, 1000);
    } else if (sosState === 'countdown' && sosCountdownSeconds === 0) {
      hapticService.stopVibration();
      timer = setTimeout(() => {
        void dispatchEmergencyAlert();
      }, 0);
    }

    return () => clearTimeout(timer);
  }, [sosState, sosCountdownSeconds, preferences.vibrationEnabled, dispatchEmergencyAlert]);

  const cancelSosCountdown = () => {
    storageService.setPendingActiveSos(null);
    if (possibleEmergencyTimerRef.current) {
      clearTimeout(possibleEmergencyTimerRef.current);
      possibleEmergencyTimerRef.current = null;
    }
    hapticService.notifyCancelled();
    setSosState('cancelled');
    setLastDeliveryState('CANCELLED');
    setSosCountdownSeconds(5);

    const cancelledEvent: SOSHistoryEvent = {
      id: `sos-cancel-${Date.now()}`,
      eventId: activeEventIdRef.current || undefined,
      timestamp: Date.now(),
      type: sosTriggerType,
      status: 'cancelled',
      deliveryState: 'CANCELLED',
      contactsNotifiedCount: 0,
      locationString: locationData?.mapsUrl || 'Location unavailable',
      notes: 'SOS cancelled by user during countdown.',
    };
    setSosHistory((prev) => {
      const next = [cancelledEvent, ...prev];
      storageService.saveSosHistory(next);
      return next;
    });

    cancelResetTimerRef.current = setTimeout(() => {
      cancelResetTimerRef.current = null;
      setSosState('normal');
    }, 2000);
  };

  const retrySosDispatch = () => {
    activeEventIdRef.current = `sos-retry-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    void dispatchEmergencyAlert();
  };

  const resetSosState = () => {
    if (possibleEmergencyTimerRef.current) {
      clearTimeout(possibleEmergencyTimerRef.current);
      possibleEmergencyTimerRef.current = null;
    }
    if (cancelResetTimerRef.current) {
      clearTimeout(cancelResetTimerRef.current);
      cancelResetTimerRef.current = null;
    }
    setSosState('normal');
    setLastDeliveryState(null);
    setSosCountdownSeconds(5);
  };

  const toggleSoundMonitoring = async (enable?: boolean): Promise<boolean> => {
    const targetState = enable !== undefined ? enable : !isSoundMonitoringActive;
    if (targetState) {
      const success = await soundClassifier.start(recordEnvironmentalAlert, handleKeywordSos);

      if (success) {
        setIsSoundMonitoringActive(true);
        updatePermissions({ microphone: 'granted' });
        return true;
      } else {
        setIsSoundMonitoringActive(false);
        updatePermissions({ microphone: 'denied' });
        return false;
      }
    } else {
      soundClassifier.stop();
      setIsSoundMonitoringActive(false);
      return true;
    }
  };

  const triggerSimulatedAlert = (category: SoundCategory = 'siren') => {
    soundClassifier.simulateAlert(category);
  };

  const dismissActiveAlert = () => {
    setActiveAlert(null);
  };

  const clearAlertsHistory = () => {
    setAlertsHistory([]);
    setActiveAlert(null);
    storageService.saveAlertHistory([]);
  };

  const toggleReminderStatus = (id: string) => {
    hapticService.vibrate(20);
    setReminders((prev) =>
      prev.map((item) => {
        if (item.id === id) {
          const nextStatus = item.status === 'done' ? 'active' : 'done';
          return { ...item, status: nextStatus };
        }
        return item;
      })
    );
  };

  const addReminderTimer = (title: string, seconds: number, icon = '⏰') => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    const initialTimeStr = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')} remaining`;
    const newRem: StoredReminderItem = {
      id: `rem-${Date.now()}`,
      title,
      time: initialTimeStr,
      status: 'active',
      icon,
      remainingSeconds: seconds,
      initialSeconds: seconds,
    };
    setReminders((prev) => [newRem, ...prev]);
  };

  const updateContacts = (newContacts: EmergencyContact[]) => {
    setContacts(newContacts);
    storageService.saveContacts(newContacts);
    if (sosState === 'no_contacts' && newContacts.length > 0) {
      setSosState('normal');
    }
  };

  const updatePreferences = (newPrefs: UserPreferences) => {
    setPreferences(newPrefs);
    storageService.savePreferences(newPrefs);
  };

  const updatePermissions = (newPerms: Partial<AppPermissions>) => {
    setPermissions((prev) => {
      const updated = { ...prev, ...newPerms };
      storageService.savePermissions(updated);
      return updated;
    });
  };

  return (
    <AppContext.Provider
      value={{
        activeTab,
        setActiveTab,
        userProfile,
        updateUserProfile,
        sosState,
        sosCountdownSeconds,
        sosTriggerType,
        isSystemArmed,
        setIsSystemArmed,
        locationData,
        lastRelayoStatus,
        lastDeliveryState,
        triggerSosCountdown,
        cancelSosCountdown,
        retrySosDispatch,
        resetSosState,
        alertsHistory,
        sosHistory,
        activeAlert,
        dismissActiveAlert,
        clearAlertsHistory,
        triggerSimulatedAlert,
        isSoundMonitoringActive,
        toggleSoundMonitoring,
        reminders,
        toggleReminderStatus,
        addReminderTimer,
        contacts,
        updateContacts,
        preferences,
        updatePreferences,
        permissions,
        updatePermissions,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
