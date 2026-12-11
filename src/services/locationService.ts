// Location Service: Real GPS Geolocation with Network Fallback, Coordinate Validation & Freshness Tracking

import type { LocationData } from '../types';

export const UNAVAILABLE_LOCATION: LocationData = {
  latitude: null,
  longitude: null,
  altitude: null,
  accuracy: null,
  mapsUrl: '',
  isAvailable: false,
  timestamp: undefined,
  stale: false,
};

export const LOCATION_STALE_THRESHOLD_MS = 120_000;

export function buildValidatedLocation(
  latitude: number | null | undefined,
  longitude: number | null | undefined,
  altitude: number | null | undefined,
  accuracy: number | null | undefined,
  timestamp?: number
): LocationData {
  if (
    typeof latitude !== 'number' ||
    typeof longitude !== 'number' ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return UNAVAILABLE_LOCATION;
  }

  const ts = typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : Date.now();
  const stale = Date.now() - ts > LOCATION_STALE_THRESHOLD_MS;

  return {
    latitude,
    longitude,
    altitude: typeof altitude === 'number' && Number.isFinite(altitude) ? altitude : null,
    accuracy: typeof accuracy === 'number' && Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null,
    mapsUrl: `https://www.google.com/maps?q=${latitude},${longitude}`,
    isAvailable: true,
    timestamp: ts,
    stale,
  };
}

class LocationService {
  private requestPosition(options: PositionOptions): Promise<LocationData | null> {
    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          const { latitude, longitude, altitude, accuracy } = position.coords;
          const validated = buildValidatedLocation(
            latitude,
            longitude,
            altitude,
            accuracy,
            position.timestamp
          );
          resolve(validated.isAvailable ? validated : null);
        },
        () => {
          resolve(null);
        },
        options
      );
    });
  }

  public async getCurrentLocation(): Promise<LocationData> {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      return UNAVAILABLE_LOCATION;
    }

    // 1. Try precise GPS first (bounded 4.5s timeout so SOS is never blocked indefinitely)
    const highAccuracy = await this.requestPosition({
      enableHighAccuracy: true,
      timeout: 4500,
      maximumAge: 30000,
    });
    if (highAccuracy) return highAccuracy;

    // 2. Fall back to network/coarse location (bounded 3s timeout)
    const coarseFallback = await this.requestPosition({
      enableHighAccuracy: false,
      timeout: 3000,
      maximumAge: 120000,
    });
    if (coarseFallback) return coarseFallback;

    return UNAVAILABLE_LOCATION;
  }
}

export const locationService = new LocationService();
