import { Capacitor, registerPlugin } from '@capacitor/core';
import { getTirthaEmpowermentUrl } from '../config/tirthaConfig';

interface ExternalLauncherPlugin {
  openExternalUrl(options: { url: string }): Promise<{ opened: boolean }>;
}

const ExternalLauncher = registerPlugin<ExternalLauncherPlugin>('ExternalLauncher');

export interface LaunchResult {
  success: boolean;
  url: string;
  error?: string;
}

class TirthaLauncherService {
  public async openTirthaHub(): Promise<LaunchResult> {
    let targetUrl = '';
    try {
      targetUrl = getTirthaEmpowermentUrl();
    } catch {
      return {
        success: false,
        url: '',
        error: 'Invalid TIRTHA URL configuration. Check VITE_TIRTHA_URL.',
      };
    }

    // Native Android/iOS Capacitor: launch via Intent.ACTION_VIEW
    if (Capacitor.isNativePlatform()) {
      try {
        await ExternalLauncher.openExternalUrl({ url: targetUrl });
        return { success: true, url: targetUrl };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Unable to open TIRTHA Hub on this device.';
        return { success: false, url: targetUrl, error: msg };
      }
    }

    // Desktop / Mobile Web: open in external browser tab
    try {
      const openedWin = window.open(targetUrl, '_blank', 'noopener,noreferrer');
      if (!openedWin) {
        return {
          success: false,
          url: targetUrl,
          error: 'Could not open TIRTHA Hub (popup blocked by browser).',
        };
      }
      return { success: true, url: targetUrl };
    } catch {
      return {
        success: false,
        url: targetUrl,
        error: 'Unable to open TIRTHA Hub link.',
      };
    }
  }
}

export const tirthaLauncherService = new TirthaLauncherService();
