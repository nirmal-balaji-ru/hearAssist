// Hybrid Sign Language Recognition Service
// Priority 1 (Option B): On-device MediaPipe HandLandmarker (instant, offline, zero API calls)
// Fallback (Option A): Groq Vision (qwen/qwen3.8-27b, round-robin) ONLY when hand gesture is not in Option B

import type { HandLandmarker, NormalizedLandmark } from '@mediapipe/tasks-vision';
import { isAiProxyConfigured, postToAiProxy } from './aiProxyClient';

export interface SignDetectionResult {
  text: string;
  source: 'mediapipe' | 'groq-vision';
  confidence: number;
}

const HAND_CONNECTIONS: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],       // Thumb
  [0, 5], [5, 6], [6, 7], [7, 8],       // Index
  [5, 9], [9, 10], [10, 11], [11, 12],  // Middle
  [9, 13], [13, 14], [14, 15], [15, 16],// Ring
  [13, 17], [17, 18], [18, 19], [19, 20],// Pinky
  [0, 17],                              // Palm base
];

function dist(a: NormalizedLandmark, b: NormalizedLandmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

class SignLanguageService {
  private landmarker: HandLandmarker | null = null;
  private isInitializing = false;
  private lastInitError: string | null = null;

  public getLastInitError(): string | null {
    return this.lastInitError;
  }

  public dispose(): void {
    if (this.landmarker) {
      try {
        this.landmarker.close();
      } catch {
        // ignore close errors
      }
      this.landmarker = null;
    }
  }

  public async ensureInitialized(): Promise<boolean> {
    if (this.landmarker) return true;
    if (this.isInitializing) {
      while (this.isInitializing) {
        await new Promise((r) => setTimeout(r, 80));
      }
      return !!this.landmarker;
    }

    this.isInitializing = true;
    this.lastInitError = null;
    try {
      // Lazy-load MediaPipe WASM runtime only when the user opens the Sign Language Camera
      const { FilesetResolver, HandLandmarker } = await import('@mediapipe/tasks-vision');
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
          try {
            this.landmarker = await HandLandmarker.createFromOptions(vision, {
              baseOptions: {
                modelAssetPath: '/mediapipe/hand_landmarker.task',
                delegate: 'GPU',
              },
              runningMode: 'VIDEO',
              numHands: 2,
              minHandDetectionConfidence: 0.55,
              minHandPresenceConfidence: 0.55,
              minTrackingConfidence: 0.55,
            });
          } catch {
            // Fallback to CPU delegate if GPU delegate is unavailable in Android WebView
            this.landmarker = await HandLandmarker.createFromOptions(vision, {
              baseOptions: {
                modelAssetPath: '/mediapipe/hand_landmarker.task',
                delegate: 'CPU',
              },
              runningMode: 'VIDEO',
              numHands: 2,
              minHandDetectionConfidence: 0.55,
              minHandPresenceConfidence: 0.55,
              minTrackingConfidence: 0.55,
            });
          }
          return true;
        } catch (err: any) {
          this.lastInitError = err?.message || 'MediaPipe initialization failed';
          await new Promise((r) => setTimeout(r, 150));
        }
      }
      return false;
    } finally {
      this.isInitializing = false;
    }
  }

  public detectVideoFrame(
    video: HTMLVideoElement,
    timestampMs: number
  ): NormalizedLandmark[][] {
    if (!this.landmarker || video.readyState < 2) return [];
    let result: any = null;
    try {
      result = this.landmarker.detectForVideo(video, timestampMs);
      return result?.landmarks || [];
    } catch {
      return [];
    } finally {
      // Always release native MediaPipe WASM result/image buffers if exposed
      if (result && typeof result.close === 'function') {
        try {
          result.close();
        } catch {
          // ignore
        }
      }
    }
  }

  public drawLandmarks(
    canvas: HTMLCanvasElement,
    hands: NormalizedLandmark[][]
  ): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    for (const lm of hands) {
      ctx.strokeStyle = '#14b8a6';
      ctx.lineWidth = 2.5;
      for (const [startIdx, endIdx] of HAND_CONNECTIONS) {
        const a = lm[startIdx];
        const b = lm[endIdx];
        if (!a || !b) continue;
        ctx.beginPath();
        ctx.moveTo(a.x * canvas.width, a.y * canvas.height);
        ctx.lineTo(b.x * canvas.width, b.y * canvas.height);
        ctx.stroke();
      }

      ctx.fillStyle = '#ffffff';
      for (const pt of lm) {
        ctx.beginPath();
        ctx.arc(pt.x * canvas.width, pt.y * canvas.height, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  /**
   * Option B: On-device geometric classifier for common static ASL/ISL signs.
   * Returns null if the hand pose does not match a known Option B sign,
   * triggering immediate fallback to Option A (Groq Vision).
   */
  public classifyOptionB(hands: NormalizedLandmark[][]): SignDetectionResult | null {
    if (!hands || hands.length === 0) return null;
    const lm = hands[0];
    if (lm.length < 21) return null;

    const wrist = lm[0];
    const palmSize = Math.max(0.05, dist(wrist, lm[9]));

    // Finger extension checks relative to wrist distance (tolerant of perspective & tilt)
    const indexExt = dist(lm[8], wrist) > dist(lm[6], wrist) * 1.04;
    const middleExt = dist(lm[12], wrist) > dist(lm[10], wrist) * 1.04;
    const ringExt = dist(lm[16], wrist) > dist(lm[14], wrist) * 1.04;
    const pinkyExt = dist(lm[20], wrist) > dist(lm[18], wrist) * 1.04;
    const thumbExt =
      dist(lm[4], lm[17]) > dist(lm[3], lm[17]) * 1.06 ||
      dist(lm[4], lm[5]) > palmSize * 0.45;

    const thumbIndexTouch = dist(lm[4], lm[8]) < palmSize * 0.42;
    const thumbUpOrientation = lm[4].y < lm[3].y && lm[4].y < lm[5].y;

    // 1. OK / THANK YOU (Thumb + Index circle, other 3 fingers extended)
    if (thumbIndexTouch && middleExt && ringExt && pinkyExt) {
      return { text: 'OK / Thank You', source: 'mediapipe', confidence: 0.9 };
    }

    // 2. HELLO / STOP (All 5 fingers open)
    if (thumbExt && indexExt && middleExt && ringExt && pinkyExt) {
      return { text: 'Hello / Stop', source: 'mediapipe', confidence: 0.92 };
    }

    // 3. WATER ("W" handshape: Index + Middle + Ring extended)
    if (indexExt && middleExt && ringExt && !pinkyExt) {
      return { text: 'Water', source: 'mediapipe', confidence: 0.88 };
    }

    // 4. I LOVE YOU (Thumb + Index + Pinky extended)
    if (thumbExt && indexExt && !middleExt && !ringExt && pinkyExt) {
      return { text: 'I Love You', source: 'mediapipe', confidence: 0.93 };
    }

    // 5. CALL ME / PHONE (Thumb + Pinky extended)
    if (thumbExt && !indexExt && !middleExt && !ringExt && pinkyExt) {
      return { text: 'Call Me', source: 'mediapipe', confidence: 0.89 };
    }

    // 6. PEACE / TWO (Index + Middle extended)
    if (!thumbExt && indexExt && middleExt && !ringExt && !pinkyExt) {
      return { text: 'Peace / Two', source: 'mediapipe', confidence: 0.91 };
    }

    // 7. GOOD / YES (Thumbs up: Thumb extended upward, other 4 curled)
    if (thumbExt && thumbUpOrientation && !indexExt && !middleExt && !ringExt && !pinkyExt) {
      return { text: 'Yes / Good', source: 'mediapipe', confidence: 0.91 };
    }

    // 8. HELP / EMERGENCY FIST (All 4 fingers curled, thumb tucked/closed)
    if (!thumbExt && !indexExt && !middleExt && !ringExt && !pinkyExt) {
      return { text: 'Help / Yes (Fist)', source: 'mediapipe', confidence: 0.85 };
    }

    // 9. ONE / YOU / ATTENTION (Only Index extended)
    if (!thumbExt && indexExt && !middleExt && !ringExt && !pinkyExt) {
      return { text: 'One / Look', source: 'mediapipe', confidence: 0.88 };
    }

    // Not in Option B vocabulary -> caller immediately falls back to Option A (Groq Vision)
    return null;
  }

  /**
   * Option A: Cloud Vision fallback via Groq (qwen/qwen3.8-27b, round-robin).
   * Only called when Option B does NOT match the gesture.
   */
  public async recognizeWithGroqVision(video: HTMLVideoElement): Promise<SignDetectionResult | null> {
    if (!isAiProxyConfigured() || video.readyState < 2) return null;

    const offscreen = document.createElement('canvas');
    const targetW = 480;
    const scale = targetW / Math.max(1, video.videoWidth);
    offscreen.width = targetW;
    offscreen.height = Math.round(video.videoHeight * scale) || 360;

    const ctx = offscreen.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, offscreen.width, offscreen.height);
    const dataUrl = offscreen.toDataURL('image/jpeg', 0.72);

    const res = await postToAiProxy<{ text?: string }>(
      '/api/sign-vision',
      { imageDataUrl: dataUrl },
      7500
    );

    const recognized = res.ok ? res.data?.text?.trim() : '';
    if (!recognized) return null;
    return { text: recognized, source: 'groq-vision', confidence: 0.82 };
  }
}

export const signLanguageService = new SignLanguageService();
