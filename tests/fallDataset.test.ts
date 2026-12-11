import test from 'node:test';
import assert from 'node:assert/strict';
import { FallDetector } from '../src/services/sensorService.ts';

type Sample = [number, number, number, number]; // [x, y, z, dtMs]

function runTrace(detector: FallDetector, samples: Sample[]): { triggered: boolean; delayMs: number | null } {
  detector.reset();
  let t = 1_000_000;
  let firstImpactAt: number | null = null;
  for (const [x, y, z, dt] of samples) {
    t += dt;
    const mag = Math.sqrt(x * x + y * y + z * z);
    if (firstImpactAt === null && mag > detector.getThreshold()) {
      firstImpactAt = t;
    }
    const res = detector.processSample(x, y, z, t);
    if (res?.triggered) {
      return { triggered: true, delayMs: firstImpactAt !== null ? t - firstImpactAt : 0 };
    }
  }
  return { triggered: false, delayMs: null };
}

test('FallDetector synthetic multi-activity dataset evaluation (non-fall vs fall-like traces)', () => {
  const detector = new FallDetector();
  detector.setSensitivity('medium'); // 25.0 m/s^2

  const nonFallTraces: Record<string, Sample[]> = {
    sitting: Array.from({ length: 15 }, () => [0.1, 9.8, 0.2, 100]),
    lying_down: [
      [0.2, 9.7, 0.5, 100],
      [3.5, 7.2, 4.1, 150],
      [8.9, 2.0, 3.5, 150],
      [9.6, 0.4, 0.8, 200],
      [9.7, 0.3, 0.6, 200],
    ],
    normal_walking: Array.from({ length: 25 }, (_, i) => [0.5, 11.5 + (i % 4), 1.5, 100]),
    running: Array.from({ length: 20 }, (_, i) => [1.5, i % 2 === 0 ? 18.5 : 6.2, 2.0, 120]),
    desk_placement: [
      [0.2, 9.8, 0.1, 100],
      [0.1, 21.5, 0.3, 80],
      [0.0, 9.81, 0.0, 150],
      [0.0, 9.81, 0.0, 150],
    ],
    phone_only_drop_bounced_no_stillness: [
      [1.0, 1.5, 1.0, 100],
      [0.0, 29.0, 2.0, 150],
      [2.0, 26.0, 1.0, 150],
      [12.0, 14.0, 8.0, 200], // picked back up immediately (no stillness)
      [5.0, 16.0, 4.0, 200],
    ],
  };

  const fallLikeTraces: Record<string, Sample[]> = {
    controlled_fall_1: [
      [0.2, 9.8, 0.1, 100],
      [1.2, 1.4, 1.0, 200], // free-fall ~2.1 m/s^2
      [2.0, 33.0, 3.0, 200], // impact ~33.2 m/s^2
      [0.3, 9.7, 0.5, 250], // stillness 1
      [0.2, 9.8, 0.4, 250], // stillness 2
      [0.1, 9.8, 0.3, 250], // stillness 3
    ],
    controlled_fall_2: [
      [0.5, 9.5, 0.2, 100],
      [0.8, 2.1, 0.9, 180],
      [4.0, 28.5, 5.0, 220],
      [9.5, 1.2, 0.8, 200], // horizontal orientation stillness 1
      [9.6, 1.1, 0.7, 200], // stillness 2
      [9.5, 1.0, 0.8, 200], // stillness 3
    ],
  };

  let fp = 0;
  let tn = 0;
  for (const [, trace] of Object.entries(nonFallTraces)) {
    const res = runTrace(detector, trace);
    if (res.triggered) fp++;
    else tn++;
  }

  let tp = 0;
  let fn = 0;
  const delays: number[] = [];
  for (const [, trace] of Object.entries(fallLikeTraces)) {
    const res = runTrace(detector, trace);
    if (res.triggered) {
      tp++;
      if (res.delayMs !== null) delays.push(res.delayMs);
    } else {
      fn++;
    }
  }

  assert.equal(fp, 0, 'Expected 0 false positives on non-fall traces');
  assert.equal(tn, Object.keys(nonFallTraces).length);
  assert.equal(tp, Object.keys(fallLikeTraces).length);
  assert.equal(fn, 0);
  assert.ok(delays.every((d) => d > 0 && d <= 1000));
});

test('FallDetector rejects backwards timestamps and resets stale free-fall across missing-sample gaps', () => {
  const detector = new FallDetector();
  detector.setSensitivity('medium');

  // Sample 1: free-fall at t=1000
  assert.equal(detector.processSample(1.0, 1.0, 1.0, 1000), null);
  // Out-of-order backwards timestamp rejected
  assert.equal(detector.processSample(0, 35.0, 0, 900), null);
  // Missing-sample gap > 1500ms (t=3000) clears prior free-fall; single impact spike should NOT trigger
  assert.equal(detector.processSample(0, 30.0, 0, 3000), null);
  assert.equal(detector.processSample(0, 9.81, 0, 3200), null);
  assert.equal(detector.processSample(0, 9.81, 0, 3400), null);
  assert.equal(detector.processSample(0, 9.81, 0, 3600), null);
});
