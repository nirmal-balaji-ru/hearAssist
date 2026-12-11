import { registerPlugin } from '@capacitor/core';

export interface BackgroundSosPlugin {
  syncConfig(options: {
    contactsJson: string;
    armed: boolean;
    sensitivity: string;
  }): Promise<{ active: boolean }>;
  isIgnoringBatteryOptimizations?(): Promise<{ ignoring: boolean }>;
  requestBatteryOptimizationExemption?(): Promise<{ opened: boolean }>;
}

export const BackgroundSos = registerPlugin<BackgroundSosPlugin>('BackgroundSos');
