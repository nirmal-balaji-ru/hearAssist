import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySpectrum, matchEmergencyKeyword } from '../src/services/soundClassifier.ts';

test('classifySpectrum does NOT misclassify human speech as a car horn', () => {
  // 512 bins @ 48kHz / 1024 FFT = 46.875 Hz/bin
  const speechBins = new Uint8Array(512);
  // Simulate broadband human voice across ~100 Hz (bin 2) to ~2500 Hz (bin 53)
  for (let i = 2; i <= 53; i++) {
    speechBins[i] = i <= 15 ? 95 : 65; // Fundamental + formants spread across speech band
  }
  // Fill remaining bins lightly so avgVol > 22
  for (let i = 54; i < 200; i++) {
    speechBins[i] = 20;
  }

  const res = classifySpectrum(speechBins, 48000, 1024);
  assert.notEqual(res.category, 'horn');
  assert.equal(res.category, null);
});

test('classifySpectrum detects a loud tonal car horn blast in 320-650 Hz', () => {
  const hornBins = new Uint8Array(512);
  // 420 Hz (bin 9) and 515 Hz (bin 11) strong tonal horn peaks, low energy elsewhere
  for (let i = 0; i < 120; i++) hornBins[i] = 25;
  hornBins[8] = 120;
  hornBins[9] = 220;
  hornBins[10] = 160;
  hornBins[11] = 205;
  hornBins[12] = 110;

  const res = classifySpectrum(hornBins, 48000, 1024);
  assert.equal(res.category, 'horn');
  assert.ok(res.confidence >= 0.8);
});

test('classifySpectrum detects high-frequency siren above 2.8 kHz', () => {
  const sirenBins = new Uint8Array(512);
  for (let i = 62; i < 240; i++) {
    sirenBins[i] = i === 80 || i === 81 ? 210 : 65; // ~3.75 kHz siren peak
  }

  const res = classifySpectrum(sirenBins, 48000, 1024);
  assert.equal(res.category, 'siren');
});

test('classifySpectrum maps vocal effort dB tiers accurately (Normal -> Standard Shout -> Emergency Scream -> Peak 129 dB)', () => {
  // Normal conversation (~60-65 dB, avgVol ~25) -> null (no false alert)
  const normal = new Uint8Array(512).fill(25);
  const rNormal = classifySpectrum(normal, 48000, 1024);
  assert.equal(rNormal.vocalTier, 'normal_conversation');
  assert.equal(rNormal.category, null);

  // Standard shout (~85-95 dB, avgVol ~74) -> general shout alert
  const shout = new Uint8Array(512).fill(74);
  const rShout = classifySpectrum(shout, 48000, 1024);
  assert.equal(rShout.vocalTier, 'standard_shout');
  assert.equal(rShout.category, 'general');
  assert.match(rShout.customTitle || '', /STANDARD SHOUT/);

  // Full emergency scream (~100-110+ dB, avgVol ~100) -> alarm alert
  const scream = new Uint8Array(512).fill(100);
  const rScream = classifySpectrum(scream, 48000, 1024);
  assert.equal(rScream.vocalTier, 'emergency_scream');
  assert.equal(rScream.category, 'alarm');
  assert.match(rScream.customTitle || '', /FULL EMERGENCY SCREAM/);

  // Peak / World-record scream (~129 dB, avgVol ~138) -> siren critical alert
  const peak = new Uint8Array(512).fill(138);
  const rPeak = classifySpectrum(peak, 48000, 1024);
  assert.equal(rPeak.vocalTier, 'peak_scream');
  assert.equal(rPeak.category, 'siren');
  assert.match(rPeak.customTitle || '', /PEAK SCREAM/);
});

test('matchEmergencyKeyword detects instinctive short emergency shouts and ignores casual speech', () => {
  assert.equal(matchEmergencyKeyword('Help! Someone please!'), 'help');
  assert.equal(matchEmergencyKeyword('Fire! Get out!'), 'fire');
  assert.equal(matchEmergencyKeyword('Stop!'), 'stop');
  assert.equal(matchEmergencyKeyword('Get back right now!'), 'get back');
  assert.equal(matchEmergencyKeyword('Call 112 immediately!'), 'call 112');
  assert.equal(matchEmergencyKeyword('Call an ambulance!'), 'call an ambulance');
  assert.equal(matchEmergencyKeyword('Save me'), 'save me');
  assert.equal(matchEmergencyKeyword('I am going to the market'), null);
});
