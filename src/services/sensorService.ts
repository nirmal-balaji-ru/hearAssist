// Sensor Service: Accelerometer 2-Stage Free-Fall + Impact + Post-Impact Stillness Pipeline
// Note: Consumer heuristic safety aid — NOT medically validated.

type ImpactCallback = (magnitude: number, confidence: number) => void;

export type FallSensitivity = 'low' | 'medium' | 'high';

export function getThresholdForSensitivity(sensitivity: FallSensitivity): number {
  switch (sensitivity) {
    case 'low':
      return 32.0; // ~3.26g (only strong impacts)
    case 'high':
      return 21.5; // ~2.19g (responsive to deliberate shakes/impacts)
    case 'medium':
    default:
      return 26.0; // ~2.65g (balanced daily carry)
  }
}

export function getRequiredSpikesForSensitivity(sensitivity: FallSensitivity): number {
  return sensitivity === 'high' ? 2 : 3;
}

export function calculateImpactConfidence(
  magnitude: number,
  threshold: number,
  hadRecentFreeFall: boolean
): number {
  if (!Number.isFinite(magnitude) || magnitude <= threshold) return 0;
  const base = Math.min(0.85, (magnitude - threshold + 10) / 26);
  const bonus = hadRecentFreeFall ? 0.15 : 0;
  return Math.min(1.0, Number((base + bonus).toFixed(3)));
}

/**
 * Stateful, deterministic fall-detection state machine so live sensor streams
 * and unit/dataset tests execute identical logic.
 */
export class FallDetector {
  private sensitivity: FallSensitivity = 'medium';
  private accelThreshold = 26.0;
  private lastFreeFallTime = 0;
  private lastImpactTime = 0;
  private lastImpactSpikeTime = 0;
  private lastSampleTime = 0;
  private impactSpikeCount = 0;
  private pendingImpact: { time: number; magnitude: number; confidence: number } | null = null;
  private stillnessSamples = 0;

  public setSensitivity(sensitivity: FallSensitivity): void {
    this.sensitivity = sensitivity;
    this.accelThreshold = getThresholdForSensitivity(sensitivity);
  }

  public getThreshold(): number {
    return this.accelThreshold;
  }

  public reset(): void {
    this.lastFreeFallTime = 0;
    this.lastImpactTime = 0;
    this.lastImpactSpikeTime = 0;
    this.lastSampleTime = 0;
    this.impactSpikeCount = 0;
    this.pendingImpact = null;
    this.stillnessSamples = 0;
  }

  /**
   * Process one 3-axis accelerometer sample (m/s^2, including ~9.81 gravity).
   * Returns `{ triggered: true, magnitude, confidence }` when fall criteria are satisfied.
   */
  public processSample(
    x: number,
    y: number,
    z: number,
    timestampMs: number
  ): { triggered: true; magnitude: number; confidence: number } | null {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(timestampMs)) {
      return null;
    }
    if (this.lastSampleTime > 0 && timestampMs < this.lastSampleTime) {
      return null; // Reject out-of-order / backwards sensor timestamps
    }
    // Reset stale short-window state across large missing-sample gaps (> 1500ms)
    if (this.lastSampleTime > 0 && timestampMs - this.lastSampleTime > 1500) {
      this.pendingImpact = null;
      this.stillnessSamples = 0;
      this.lastFreeFallTime = 0;
      this.impactSpikeCount = 0;
    }
    this.lastSampleTime = timestampMs;

    const magnitude = Math.sqrt(x * x + y * y + z * z);
    if (!Number.isFinite(magnitude)) return null;

    // 1. Track brief free-fall dip (< 4.5 m/s^2)
    if (magnitude < 4.5) {
      this.lastFreeFallTime = timestampMs;
    }

    // 2. If waiting for post-impact stillness confirmation, evaluate settling near 1g (9.81 +/- 3.5)
    if (this.pendingImpact) {
      if (timestampMs - this.pendingImpact.time > 1800) {
        this.pendingImpact = null;
        this.stillnessSamples = 0;
      } else if (Math.abs(magnitude - 9.81) <= 3.5) {
        this.stillnessSamples += 1;
        if (
          this.stillnessSamples >= 3 &&
          (this.lastImpactTime === 0 || timestampMs - this.lastImpactTime > 10000)
        ) {
          const hit = this.pendingImpact;
          this.pendingImpact = null;
          this.stillnessSamples = 0;
          this.impactSpikeCount = 0;
          this.lastImpactTime = timestampMs;
          return { triggered: true, magnitude: hit.magnitude, confidence: hit.confidence };
        }
      } else if (magnitude > this.accelThreshold) {
        // Continuous vigorous shaking/running resets stillness
        this.stillnessSamples = 0;
      }
    }

    // 3. Detect high-G impact spike (with 150ms debounce so one short bump/tap never counts as multiple spikes)
    if (magnitude > this.accelThreshold) {
      const hadRecentFreeFall =
        this.lastFreeFallTime > 0 && timestampMs - this.lastFreeFallTime <= 1000;
      const sinceLastSpike = timestampMs - this.lastImpactSpikeTime;
      if (this.lastImpactSpikeTime > 0 && sinceLastSpike < 150) {
        return null; // Same physical short bump/transient
      }
      if (this.lastImpactSpikeTime > 0 && sinceLastSpike <= 1200) {
        this.impactSpikeCount += 1;
      } else {
        this.impactSpikeCount = 1;
      }
      this.lastImpactSpikeTime = timestampMs;

      const requiredSpikes = getRequiredSpikesForSensitivity(this.sensitivity);
      if (
        (hadRecentFreeFall || this.impactSpikeCount >= requiredSpikes) &&
        (this.lastImpactTime === 0 || timestampMs - this.lastImpactTime > 10000)
      ) {
        const confidence = calculateImpactConfidence(magnitude, this.accelThreshold, hadRecentFreeFall);
        if (confidence > 0.45) {
          this.pendingImpact = { time: timestampMs, magnitude, confidence };
          this.stillnessSamples = 0;
        }
      }
    }

    return null;
  }
}

class SensorService {
  private isListening = false;
  private impactCallbacks: Set<ImpactCallback> = new Set();
  private detector = new FallDetector();
  private isBarometerAvailable = false;

  public setSensitivity(sensitivity: FallSensitivity) {
    this.detector.setSensitivity(sensitivity);
  }

  public async requestPermission(): Promise<boolean> {
    if (typeof window === 'undefined') return false;

    if (
      typeof (DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> })
        .requestPermission === 'function'
    ) {
      try {
        const response = await (
          DeviceMotionEvent as unknown as { requestPermission: () => Promise<string> }
        ).requestPermission();
        return response === 'granted';
      } catch {
        return false;
      }
    }

    return true;
  }

  public startListening(onImpactDetected: ImpactCallback): void {
    this.impactCallbacks.add(onImpactDetected);

    if (this.isListening) return;

    if (typeof window !== 'undefined' && 'DeviceMotionEvent' in window) {
      window.addEventListener('devicemotion', this.handleMotion, true);
      this.isListening = true;
    }

    if (typeof window !== 'undefined' && 'Barometer' in window) {
      this.isBarometerAvailable = true;
    }
  }

  public stopListening(onImpactDetected?: ImpactCallback): void {
    if (onImpactDetected) {
      this.impactCallbacks.delete(onImpactDetected);
    }
    if (this.impactCallbacks.size === 0 && this.isListening) {
      if (typeof window !== 'undefined') {
        window.removeEventListener('devicemotion', this.handleMotion, true);
      }
      this.isListening = false;
      this.detector.reset();
    }
  }

  public getSensorStatus() {
    return {
      accelerometerActive: this.isListening,
      barometerAvailable: this.isBarometerAvailable,
      threshold: this.detector.getThreshold(),
    };
  }

  private handleMotion = (event: DeviceMotionEvent): void => {
    const acc = event.accelerationIncludingGravity || event.acceleration;
    if (!acc || acc.x === null || acc.y === null || acc.z === null) return;

    const result = this.detector.processSample(acc.x, acc.y, acc.z, Date.now());
    if (result) {
      this.notifyImpact(result.magnitude, result.confidence);
    }
  };

  private notifyImpact(magnitude: number, confidence: number): void {
    this.impactCallbacks.forEach((cb) => cb(magnitude, confidence));
  }

  public simulateImpact(magnitude = 29.5): void {
    this.notifyImpact(magnitude, 0.88);
  }
}

export const sensorService = new SensorService();
