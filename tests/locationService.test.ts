import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildValidatedLocation,
  UNAVAILABLE_LOCATION,
  LOCATION_STALE_THRESHOLD_MS,
} from '../src/services/locationService.ts';

test('buildValidatedLocation rejects invalid or out-of-range coordinates', () => {
  assert.deepEqual(buildValidatedLocation(null, 78.0, null, 10), UNAVAILABLE_LOCATION);
  assert.deepEqual(buildValidatedLocation(NaN, 78.0, null, 10), UNAVAILABLE_LOCATION);
  assert.deepEqual(buildValidatedLocation(91, 78.0, null, 10), UNAVAILABLE_LOCATION);
  assert.deepEqual(buildValidatedLocation(16.5, 181, null, 10), UNAVAILABLE_LOCATION);
});

test('buildValidatedLocation formats valid coordinates and detects staleness', () => {
  const freshTs = Date.now() - 5000;
  const fresh = buildValidatedLocation(16.5062, 80.648, 25, 12, freshTs);
  assert.equal(fresh.isAvailable, true);
  assert.equal(fresh.stale, false);
  assert.equal(fresh.mapsUrl, 'https://www.google.com/maps?q=16.5062,80.648');

  const staleTs = Date.now() - (LOCATION_STALE_THRESHOLD_MS + 10000);
  const stale = buildValidatedLocation(16.5062, 80.648, null, 50, staleTs);
  assert.equal(stale.isAvailable, true);
  assert.equal(stale.stale, true);
});
