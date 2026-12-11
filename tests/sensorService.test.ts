import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FallDetector,
  getThresholdForSensitivity,
  calculateImpactConfidence,
} from '../src/services/sensorService.ts';

test('getThresholdForSensitivity returns expected calibrated thresholds', () => {
  assert.equal(getThresholdForSensitivity('low'), 32.0);
  assert.equal(getThresholdForSensitivity('medium'), 26.0);
  assert.equal(getThresholdForSensitivity('high'), 21.5);
});

test('calculateImpactConfidence returns 0 below threshold and boosts for free-fall', () => {
  assert.equal(calculateImpactConfidence(18.0, 25.0, false), 0);
  assert.equal(calculateImpactConfidence(NaN, 25.0, true), 0);

  const withoutFreeFall = calculateImpactConfidence(30.0, 25.0, false);
  const withFreeFall = calculateImpactConfidence(30.0, 25.0, true);
  assert.ok(withoutFreeFall > 0 && withoutFreeFall <= 0.85);
  assert.ok(withFreeFall > withoutFreeFall);
  assert.ok(withFreeFall <= 1.0);
});

test('FallDetector rejects normal walking/pocket jostle and detects free-fall + impact + stillness', () => {
  const detector = new FallDetector();
  detector.setSensitivity('medium');

  // 1. Simulated walking (11 - 15 m/s^2 oscillations, no free-fall)
  let t = 1000;
  for (let i = 0; i < 20; i++) {
    const res = detector.processSample(0, 12.5 + (i % 3), 2.0, t);
    assert.equal(res, null);
    t += 100;
  }

  // 2. Single desk-tap spike without free-fall or second spike -> should NOT trigger
  assert.equal(detector.processSample(0, 26.5, 0, t), null);
  t += 200;
  assert.equal(detector.processSample(0, 9.81, 0, t), null);

  // 3. Simulated fall: brief free-fall (<4.5) -> high impact (>25) -> 3 post-impact stillness samples (~9.81)
  t += 5000;
  assert.equal(detector.processSample(1.0, 1.5, 1.0, t), null); // free-fall ~2.06 m/s^2
  t += 250;
  assert.equal(detector.processSample(0, 32.0, 4.0, t), null); // impact ~32.25 m/s^2 (awaits stillness)
  t += 200;
  assert.equal(detector.processSample(0, 9.8, 0.2, t), null); // stillness 1
  t += 200;
  assert.equal(detector.processSample(0.1, 9.9, 0.1, t), null); // stillness 2
  t += 200;
  const fall = detector.processSample(0, 9.7, 0.3, t); // stillness 3 -> TRIGGERED
  assert.ok(fall !== null && fall.triggered === true);
  assert.ok(fall!.confidence > 0.65);

  // 4. Cooldown blocks immediate duplicate trigger within 10s
  t += 500;
  assert.equal(detector.processSample(1.0, 1.0, 1.0, t), null);
  t += 200;
  assert.equal(detector.processSample(0, 34.0, 0, t), null);
  t += 200;
  assert.equal(detector.processSample(0, 9.8, 0, t), null);
  t += 200;
  assert.equal(detector.processSample(0, 9.8, 0, t), null);
  t += 200;
  assert.equal(detector.processSample(0, 9.8, 0, t), null);
});

test('FallDetector ignores rapid 20ms short-bump samples and respects sensitivity spike counts', () => {
  const detector = new FallDetector();
  detector.setSensitivity('high'); // threshold 21.5, requires 2 debounced spikes (>=150ms apart)

  // Single short bump producing 3 samples 20ms apart -> must NOT trigger
  let t = 20_000;
  assert.equal(detector.processSample(0, 24.0, 0, t), null);
  assert.equal(detector.processSample(0, 24.0, 0, t + 20), null);
  assert.equal(detector.processSample(0, 24.0, 0, t + 40), null);
  assert.equal(detector.processSample(0, 9.8, 0, t + 200), null);
  assert.equal(detector.processSample(0, 9.8, 0, t + 400), null);
  assert.equal(detector.processSample(0, 9.8, 0, t + 600), null);

  // Two deliberate shakes > 21.5 spaced 250ms apart + stillness -> triggers on high sensitivity
  t = 40_000;
  assert.equal(detector.processSample(0, 25.0, 0, t), null);
  assert.equal(detector.processSample(0, 25.0, 0, t + 250), null);
  assert.equal(detector.processSample(0, 9.8, 0, t + 450), null);
  assert.equal(detector.processSample(0, 9.8, 0, t + 650), null);
  const triggered = detector.processSample(0, 9.8, 0, t + 850);
  assert.ok(triggered !== null && triggered.triggered === true);
});
